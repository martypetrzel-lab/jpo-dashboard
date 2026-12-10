import { sign } from 'node:crypto';
import { routeAlert } from './route-alert.cjs';

const TOKEN_URL='https://oauth2.googleapis.com/token';
const SCOPE='https://www.googleapis.com/auth/firebase.messaging';
const binding=Object.freeze({project:'firewatch-cz-push',account:'firewatch-push-sender@firewatch-cz-push.iam.gserviceaccount.com'});
const TOPIC=/^fwcz_new_[a-z0-9_]{2,100}$/;
const allowed=['stredocesky','pardubicky','ustecky','jihomoravsky','vysocina'];
const classNames={fire:'Požár',traffic:'Dopravní nehoda',technical:'Technická pomoc',rescue:'Záchrana osob nebo zvířat',hazmat:'Únik nebezpečných látek',false_alarm:'Planý poplach'};
const regionNames={stredocesky:'Středočeský kraj',pardubicky:'Pardubický kraj',ustecky:'Ústecký kraj',jihomoravsky:'Jihomoravský kraj',vysocina:'Kraj Vysočina'};
const safeText=(x)=>String(x||'').replace(/[<>&\r\n\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim().slice(0,90);

export function publicMessage(event, topics, now) {
  if (!topics.length || topics.length>2 || topics.some(t=>!TOPIC.test(t))) return null;
  const type=Object.hasOwn(classNames,event.event_type)?classNames[event.event_type]:'Zásah hasičů';
  const place=safeText(event.city_text)||regionNames[event.source];
  return { condition:topics.map(topic=>"'"+topic+"' in topics").join(' || '),
    data:{ kind:'new_dispatch',event:event.id,topics:topics.join(','),body:type+' · '+place,when:String(now) },
    android:{priority:'HIGH',ttl:'300s',restricted_package_name:'cz.firewatchcz.app'} };
}

export function credential(input) {
  if (!input) return null;
  try {
    const v=JSON.parse(input);
    if(v.type==='service_account'&&v.project_id===binding.project&&v.client_email===binding.account
       &&typeof v.private_key==='string'&&v.private_key.startsWith('-----BEGIN PRIVATE KEY-----'))return v;
  }catch{}
  return null;
}

function googleSender(account, request=fetch) {
  let oauthToken='', expires=0;
  async function getAccess() {
    if(oauthToken && Date.now()+60000<expires) return oauthToken;
    const iat=Math.floor(Date.now()/1000);
    const enc=(obj)=>Buffer.from(JSON.stringify(obj)).toString('base64url');
    const unsigned=enc({alg:'RS256',typ:'JWT'})+'.'+enc({iss:account.client_email,scope:SCOPE,aud:TOKEN_URL,iat,exp:iat+3600});
    const assertion=unsigned+'.'+sign('RSA-SHA256',Buffer.from(unsigned),account.private_key).toString('base64url');
    const response=await request(TOKEN_URL,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
    if(!response.ok)throw Object.assign(new Error('OAuth rejected'),{code:'oauth_'+response.status});
    const value=await response.json();
    if(typeof value.access_token!=='string'||!Number.isFinite(value.expires_in))throw Object.assign(new Error('OAuth invalid'),{code:'oauth_invalid'});
    oauthToken=value.access_token;expires=Date.now()+value.expires_in*1000;
    return oauthToken;
  }
  return async(message,{validateOnly=false}={})=>{
    const auth=await getAccess();
    const res=await request('https://fcm.googleapis.com/v1/projects/'+binding.project+'/messages:send',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'Authorization':'Bearer '+auth,'Content-Type':'application/json'},
      body:JSON.stringify({message, validate_only:validateOnly})
    });
    if(!res.ok){if(res.status===401){expires=0;}throw Object.assign(new Error('FCM rejected'),{code:'fcm_'+res.status});}
  };
}

export async function publishOnce({pool,send,clock=Date.now,minCreated=0,mode='live',log=console}) {
  const now=clock();
  const result=await pool.query(`
    SELECT id,source,title,event_type,city_text,district_text,description_raw,is_jpo_event,
      is_closed,normalized_status,source_record_unavailable,first_seen_at,reported_at,pub_date,start_time_iso
    FROM events e
    WHERE e.source=ANY($1::text[]) AND e.external_id IS NOT NULL AND e.is_closed IS FALSE
      AND e.is_jpo_event IS TRUE AND e.first_seen_at >= $2::timestamptz AND e.first_seen_at <= $3::timestamptz
      AND NOT EXISTS (SELECT 1 FROM android_push_receipt r WHERE r.event_id=e.id AND r.mode=$4)
    ORDER BY e.first_seen_at ASC, e.id LIMIT 40
  `,[allowed,new Date(Math.max(now-3*60000,minCreated)),new Date(now-3000),mode]);
  let sent=0;
  for(const event of result.rows){
    const topics=routeAlert(event,now);
    const message=publicMessage(event,topics,now);
    if(!message)continue;
    const claim=await pool.query(`INSERT INTO android_push_receipt(event_id,mode) VALUES ($1,$2)
      ON CONFLICT(event_id,mode) DO NOTHING RETURNING event_id`,[event.id,mode]);
    if(claim.rowCount!==1)continue;
    try {
      await send(message,{validateOnly:mode==='validate'});
      sent++;
    }catch(error){
      // A timeout may already have reached Google. No automated retry flood.
      log.warn('[android-push] send_failed', /^((oauth|fcm)_(\d{3}|invalid))$/.test(error?.code||'')?error.code:'unconfirmed');
      break;
    }
  }
  return sent;
}

export function startAndroidPush(pool, env=process.env, log=console) {
  const mode=env.FIREWATCH_ANDROID_PUSH_MODE;
  if(mode!=='validate'&&mode!=='live')return null;
  const account=credential(env.FIREWATCH_ANDROID_PUSH_SERVICE_ACCOUNT_JSON);
  if(!account){log.warn('[android-push] missing_or_wrong_service_account');return null;}
  const minCreated=Date.now();
  const send=googleSender(account);
  if(mode==='validate'){
    void send({topic:'fwcz_validation_only',data:{kind:'disabled_test'},
      android:{restricted_package_name:'cz.firewatchcz.app',ttl:'0s'}},{validateOnly:true})
      .then(()=>log.info('[android-push] startup dry-run accepted'))
      .catch(error=>log.warn('[android-push] startup dry-run rejected',
        /^((oauth|fcm)_(\d{3}|invalid))$/.test(error?.code||'')?error.code:'unconfirmed'));
  }

  let busy=false,ready=false,prune=0;
  const tick=async()=>{
    if(busy)return;
    busy=true;
    try{
      if(!ready){await pool.query(`CREATE TABLE IF NOT EXISTS android_push_receipt(
         event_id TEXT NOT NULL,mode TEXT NOT NULL,attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
         PRIMARY KEY(event_id,mode)
      )`);ready=true;}
      if(Date.now()>prune){await pool.query("DELETE FROM android_push_receipt WHERE attempted_at<NOW()-INTERVAL '2 days'");prune=Date.now()+3600000;}
      const count=await publishOnce({pool,send,minCreated,mode,log});
      if(count)log.info('[android-push]',JSON.stringify({mode,count}));
    }catch(error){log.warn('[android-push] worker_failed',/^[0-9A-Z]{5}$/.test(error?.code||'')?error.code:'internal');}
    finally{busy=false;}
  };
  void tick();
  return setInterval(tick,20000);
}
