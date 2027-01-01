# Unannounced

Finds endpoints, pages and features that companies have published but not announced.

Every six hours it reads each company's API spec and sitemap. For some, such as ChatGPT, Discord and Spotify, it also reads the scripts their web apps send to a visitor who is not signed in. If something new appears and the changelog does not mention it, it opens an issue. When the changelog does mention it, the finding closes with the number of days it was early.

Example: Stripe's `/v2/billing/contracts` appeared in its public spec on 25 June 2026. The changelog announced the Contracts API on 16 December, 174 days later.

## Use it

```bash
bun run check                                        # look for changes now
bun run report                                       # list everything still unannounced
bun run report --company stripe
bun run backfill --company stripe --since 2026-03-01 # replay a spec's Git history
```

To change the code, run `bun install` once, then `bun run test`. It checks the types and runs the tests. Data from files and other sites is typed by the checks in `src/json.ts`, not by casts. Running the monitor needs nothing installed.

The schedule runs on this Mac: `scripts/install.sh` sets it up, and `~/Library/Logs/unannounced.log` shows what it did.

Add a company in `companies.json`. The first read records what already exists and reports nothing. Before adding one:

- Check that the site's `robots.txt` allows every address.
- Give it a changelog or newsroom with dates. Without one, nothing can be called unannounced.
- If its scripts are on another host, list that host in `scriptHosts`. Scripts from hosts that are not listed are left out.
- Use `onlyPages` and `ignorePages` to leave out blog posts, templates and copies for other countries.
- Replay a spec only as far back as the changelog goes. An older start calls things unannounced when the changelog only lost them.

## The timeline

`bun run site` writes the timeline to `dist/index.html`. Vercel does the same after every push to `main`. Anyone can open it at https://unreleased.fyi. Preview builds need a Vercel sign-in.

Today is open and every earlier day is one line that opens. When today has nothing, the newest day is open instead. The company menu can narrow the page to one or more companies. The chosen ones are part of the address, such as https://unreleased.fyi/#openai,stripe, so a view can be shared. Each finding is on the day it first appeared, under its own address. The page shows only what was recorded: addresses, dates, and the company's own description of a single endpoint. A changelog match is a link to the entry it was found in, or to the changelog when entries have no address of their own. A finding without a match has no label. It never says that something was announced, because a match only compares names.

The page carries its findings as data and draws a day when someone opens it. The newest days come before the script and the older ones after it, so the page is ready before the whole file has arrived. Folded days hold their words as plain text, so searching the page still finds them.

Pointing at a link shows a card with the title, description, picture and icon that the page publishes for this purpose, word for word. Each check reads newly linked pages once and saves small copies in `state/previews.json` and `state/pictures/`, so looking at a card tells the other site nothing. A page that refuses or has no title has no card, and touch screens just open the link.

With a page served locally, `bun run check:ui` checks its layout.

## What it takes from scripts

- **Interface text**, grouped by feature. It takes at least three new strings to make a finding. Reworded labels and text that only moved are left out.
- **Page paths**, **model names** and **flags** with readable names.

Script findings are weaker evidence than a spec. Text can belong to a test, an old feature or something that never ships. They are never marked withdrawn, because sites serve several builds at once.

Scripts are remembered in `.cache/`, so only new files are downloaded. Raise `VERSION` in `src/scripts.ts` after changing what is extracted.

## What the results mean

- **Unannounced** means the changelog does not name it. It may still have a public docs page, and the report says so when it finds one.
- Matching is by name, so it makes mistakes. When unsure, it leaves a finding open, because a wrong match would hide it.
- `notPublic` means the company marked the endpoint that way in its own spec, for example with `x-stripeNotPublic`.
- Lead times count from the first time the item was seen in the file.

## Rules

- It reads public files only, and leaves out sites that refuse automated visitors, such as `claude.ai`, or whose `robots.txt` says no, such as Instagram and Netflix. It never calls the endpoints it finds and never sends credentials.
- If any part of a company's sitemap, spec, scripts or changelog cannot be read, nothing is recorded for that company until the next run.
- After four unreadable checks in a row, about a day, it opens an issue saying so.

State lives in `state/`, so Git history shows when each item appeared. The rules for how a finding changes are at the top of `src/findings.ts`.
