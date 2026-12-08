# FireWatch CZ: Facebook daily summary
This in-process task is off unless the production web service is configured
with a **sealed** `FIREWATCH_FACEBOOK_PAGE_TOKEN`. Use a valid long-lived Page
token for **Firewatchcz** (61587385144926), not a developer user or app token.
Required Graph permissions: pages_manage_posts, pages_read_engagement,
pages_show_list. Do not copy tokens to chat, commit history, tickets or logs.

The next new daily period is checked at 07:00 Europe/Prague. The service does
not backfill missed publication dates. It skips days with sparse primary ESP
coverage (under 18 distinct local hours) or zero records. Published figures
are aggregate, filtered to recorded HZS/JPO events, not official Czech totals.
The target identity is checked before any post using the same bearer token.

A persistent claim prevents accidental duplicates. A timeout/restart after
an attempted POST is not retried automatically: check the official Facebook
Page before considering any manual follow-up. Railway deployment logs use
the prefix `[facebook-daily]` and record safe state and published post ID
only. Remove the variable and redeploy to stop. No credentials in this file.

The detailed format includes the recorded breakdown by type and region and up
to four examples. Examples use approved type wording and municipality only;
no free-form title, private address, cause or injury text is published.
Recently observed earlier open incidents with a verified alarm level are shown
separately and do not inflate the reported day’s count.
