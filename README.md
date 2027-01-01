# unreleased.fyi

Finds endpoints, pages and features that companies have published but not announced. The results are at https://unreleased.fyi.

Every six hours it reads each company's public API spec and sitemap. For some companies it also reads the scripts their web app sends to signed-out visitors. Anything new that the changelog doesn't mention becomes a finding. If the changelog mentions it later, the finding is marked announced.

For example, Stripe's `/v2/billing/contracts` appeared in its public spec on 25 June 2026. The changelog announced the Contracts API 174 days later, on 16 December.

## Commands

You need [Bun](https://bun.sh).

```bash
bun run check                                        # look for changes now
bun run report                                       # list everything still unannounced
bun run report --company stripe
bun run backfill --company stripe --since 2026-03-01 # replay a spec's Git history
bun run site                                         # build the site into dist/
```

To change the code, run `bun install`, then `bun run test` for types and tests. `bun run check:ui` checks the layout of a locally served page.

`scripts/install.sh` schedules the check on a Mac. The log is `~/Library/Logs/unannounced.log`. Vercel rebuilds the site after every push to `main`.

## Add a company

Add it to `companies.json`. The first read records what already exists and reports nothing.

- Check that `robots.txt` allows every address.
- Add a changelog or newsroom with dates.
- If its scripts are on another host, list that host in `scriptHosts`.
- Use `onlyPages` and `ignorePages` to skip blog posts, templates and country copies.
- Don't backfill further than the changelog goes, or old features will look unannounced.

## How to read the results

- **Unannounced** means no match in the changelog. The feature may still have a public docs page.
- Matches compare names, so some are wrong or missing. Each match links to its changelog entry.
- Lead times count from the first time the item was seen.
- `notPublic` means the company's own spec marks the endpoint that way, for example with `x-stripeNotPublic`.
- Script findings are weaker evidence than a spec. The text can belong to a test or an old feature. They are never marked withdrawn, because sites serve several builds at once.

## Rules

- It reads public files only. It never calls the endpoints it finds or sends credentials.
- It skips sites that refuse automated visitors or disallow them in `robots.txt`.
- If any source for a company can't be read, nothing is recorded for that company in that run. After four failed checks in a row it opens an issue.

Results are stored in `state/`. The rules for how a finding changes are at the top of `src/findings.ts`.
