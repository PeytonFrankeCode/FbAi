# The Card Huddle

## Founding principle: free for collectors, with one paid exception

The Card Huddle is free for every collector (owner, Oct 2026). Never propose,
build or bring back a paywall, a "Pro" plan, or lock an existing collector
feature behind payment. The Pro idea was tried and dropped as a mistake.

The one exception is **Huddle AI** (owner, Oct 2026), because every AI answer
costs real money. The optional plans: **Ad-free** ($1.99/month or
$16.99/year, no ads, no AI) and **Huddle+** (no ads plus Huddle AI) in three
sizes: Rookie $4.99, Veteran $9.99, Hall of Fame $19.99 a month, with $3, $7
and $13 of AI credits a month. Credits are metered from the real token cost of
each answer (Haiku for normal answers, Sonnet for Deep answers), so no
subscriber can cost more than their credits, and the plan picker shows what
each plan truly buys. Collectors only ever see AI tokens, never the dollar
credits: showing them would show the margin (owner, Oct 2026). The plan
cards promise "2.5 million+", "6.5 million+" and "12.5 million+ AI tokens each
month"; the real allowance is 3, 7 and 13 million (1 million per $1 of cost),
so the "+" always holds. Subscribers from before the plans keep their price with
Rookie's credits. Huddle+ members can also buy extra tokens (owner, Nov 2026):
any amount from $3 to $100 at $1.50 per million tokens, a one-off payment;
they never expire and are spent only after the month's plan tokens. Not sold
to anyone without a plan. Huddle AI is the only collector feature that needs a plan.
The one free way in is a 7-day free trial of Huddle+ (owner, Nov 2026): once
per account, card taken at checkout, and Rookie's tokens whatever the plan, so
a cancelled trial costs at most the cheapest plan's credits. Otherwise there
are no free AI questions. Nothing else moves behind it: searches,
prices, charts, checklists, alerts and every other collector tool stay free,
and a new feature is free unless the owner says otherwise.

The principle is for independent collectors, not businesses (owner, Oct
2026). The one paid offering is **Card Huddle for Business**: a separate
product for card shops, centred on inventory and AI analysis of it
(launch price $20/month). It is built for shop workflows, never by taking
something collectors have and locking it away. Nothing a collector uses on
the site is ever gated, moved into Business, or degraded to sell it.

The collector site earns from things that never stand between a collector
and a feature:

- eBay Partner Network links on listings and sales.
- Display ads (AdSense today; a premium network such as Raptive or
  Mediavine once traffic qualifies).
- Sponsors.
- The Bounty Board fee (owner, Nov 2026): collectors post a card they want
  and what they'll pay; browsing, posting and claiming are free, and on a
  finished deal the site takes 8%, 4% from the buyer and 4% from the seller.
  Payments run through Stripe Connect: the buyer's money is held until the
  card arrives (or 10 days after it ships), sellers are paid out by Stripe,
  disputes are decided by the owner in admin. Raw cards are allowed (photos
  of front and back before the buyer pays); slabs also need the cert number.
  New sellers are capped at $100 bounties, rising with finished sales.
  Taking payments needs `BOUNTY_PAYMENTS=on` and Connect enabled in Stripe.
- The Partner program (owner, Nov 2026): creators apply from My Account and
  the owner approves them in Admin. An approved partner gets a `?ref=` link
  and earns 15% of every payment a member from that link makes in the
  member's first 12 months (paid invoices only, held 30 days, refunds taken
  back, no self-referral), paid by PayPal once $25 is ready. 15% of the price
  keeps every plan profitable even when a member uses all their AI credits;
  never more than 20%. It is a cost of growth, not a collector feature.
  No reward for free sign-ups (owner, Dec 2026: "I usually only pay if I get
  paid"); the old $0.15 one ended with Terms v4. Never bring it back. Sign-ups
  still count for the leaderboard. Never pay partners for ad views, clicks or
  ad revenue, and never show them ad figures (AdSense terms).
  Qualified visitor rewards (owner, Dec 2026): $0.30 per 100 qualified
  visitors ($3 per 1,000), up to 5,000 a month. A qualified visitor is a
  person from the partner's link whose first search passes reCAPTCHA (0.5+),
  classed as a person by the Worker (not a bot or datacentre), on a network
  not counted for any partner in 30 days and not the partner's own; needs
  Partner Terms v3. It is a fixed rate per real visitor, never tied to ads
  being shown or clicked and never moved with ad earnings; that is what
  keeps it within AdSense rules. Partner Terms section 6 spells out invalid
  traffic (bots, click farms, paid-to-click, pop-unders, VPN farms, asking
  for ad clicks) and what happens; keep it that clear. Owner can pause a
  partner's visitor rewards and void unpaid ones in Admin;
  `PARTNER_VISITS=off` stops it for everyone.
  Reward countries (owner, Dec 2026): visitor rewards count only people in
  the US, Canada, UK, Ireland, Australia and New Zealand; the 15% counts
  everyone. Terms v4: applies once a partner accepts, or from Jan 10 2027. A
  fixed list, never set from ad earnings.

Sold data (owner, Nov 2026): eBay sales only. The Card API ($7/month,
licensed; credit it, never present its data as our own collection) plus the
auction watcher: the Worker follows $30+ auctions to their end through the
Browse API and records the final winning bid. The owner chose to publish
those sales knowing eBay's terms may not allow sold prices derived from the
Browse API and that the site's API keys (live listings, EPN) are the risk.
Ramped over two weeks (200 a day more, up to 3,000), gated on The Card API's prices
(starts at 3 exact matches; pauses itself under 95% exact once 20+ match), tagged vendor 'auctionwatch' so AUCTION_PUBLISH=off stops it and
CARDAPI_MODE=purge-auctionwatch removes it. Use only modern eBay APIs (Browse,
OAuth); never the legacy Trading/Finding/Shopping APIs (retired by June 2027).

The plans stay optional: apart from Huddle AI, everything works the same
without one.

Card Huddle for Business is paused (owner, Oct 2026): `BIZ_PAUSED` in
server.js. The owner keeps full use with the admin key; the code and API stay
for later.

Languages (owner, Dec 2026): the site is written in English and offered in
Spanish by public/i18n.js with the phrase book public/es.js (one
`English¦Spanish` line each). New or changed wording on the app or the
affiliate page needs its line there, or Spanish readers see English. Legal
pages, news and the player pages stay in English.

## Working with the owner

- **End every reply that did work with a short summary at the bottom** of what
  was done: what changed, where (PR or branch), and anything the owner needs to
  do (owner, Oct 2026).
- Commit, push and open pull requests without asking first (owner, Oct 2026).
- Merge a pull request the site needs without asking, once every test passes
  (owner, Dec 2026: "You can merge if we need it from now on"), and say so
  after. Still ask first for anything the owner has put on hold.
- The owner has no terminal, console or wrangler. Run every command yourself;
  give dashboard click-paths or browser URLs for anything only they can do.
