import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const html=fs.readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const css=fs.readFileSync(new URL("../public/interface.css",import.meta.url),"utf8");
const app=fs.readFileSync(new URL("../public/app.js",import.meta.url),"utf8");

test("workspace navigation exposes the core product areas without duplicating pages",()=>{
  for(const view of ["overview","events","map","analytics","regions","reports","admin"])
    assert.match(html,new RegExp(`data-workspace="${view}"`));
  assert.match(app,/const WORKSPACE_VIEWS/);
  assert.match(app,/setWorkspaceView/);
  for(const id of ["overviewOpenCount","overviewTotalCount","overviewClosedCount","overviewMajorCount","overviewMapCount","overviewMissingCount"])
    assert.match(html,new RegExp(`id="${id}"`));
});

test("event filters share period, region and search state through the URL",()=>{
  for(const period of ["today","yesterday","last7","last30","custom"])
    assert.match(html,new RegExp(`option value="${period}"`));
  assert.match(app,/syncUrlWithFilters/);
  assert.match(app,/restoreUiFromUrl/);
  assert.match(app,/activeFilterChips/);
});

test("responsive UI uses mobile cards, accessible targets and reduced motion",()=>{
  assert.match(css,/\.desktopEventsTable\s*\{display:none !important;\}/);
  assert.match(css,/\.eventsMobileList\s*\{display:grid !important;\}/);
  assert.match(css,/min-height:44px/);
  assert.match(css,/@media\(prefers-reduced-motion:reduce\)/);
  assert.match(html,/aria-label="Zapnout celou obrazovku"/);
});

test("regional lists render only their own rows and keep manual entries in the right region", async ()=>{
  await import("../public/event-utils.js");
  const rows=[
    { id:"stc", source:"stredocesky" },
    { id:"pak", source:"pardubicky" },
    { id:"pra", source:"praha" },
    { id:"manual-pra", source:"manual", event_region:"Hlavní město Praha" },
    { id:"manual-unknown", source:"manual" },
  ];
  assert.deepEqual(FireWatchData.eventsForRegion(rows,"stredocesky").map(x=>x.id),["stc"]);
  assert.deepEqual(FireWatchData.eventsForRegion(rows,"pardubicky").map(x=>x.id),["pak"]);
  assert.deepEqual(FireWatchData.eventsForRegion(rows,"praha").map(x=>x.id),["pra","manual-pra"]);
  assert.match(app,/sortEvents\(rows,/);
  assert.match(app,/const major = rows.filter\(isMajorEventItem\)/);
  assert.match(app,/tr.dataset.eventId = String\(it.id\)/);
  for (const region of ["stredocesky","pardubicky","praha"]) {
    assert.equal((html.match(new RegExp(`data-event-region="${region}"`,"g"))||[]).length,2);
  }
  assert.match(html,/id="eventsTableCountInfo"[^>]+aria-live="polite"/);
});
