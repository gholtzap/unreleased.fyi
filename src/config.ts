import { either, isString, listOf, literal, optional, parseJson, shape } from "./json";

export type SpecFormat = "openapi" | "sdk-api-md";

/** A spec lives at a plain address, or in a GitHub repository whose history can be replayed. */
type UrlSpec = { id: string; format: SpecFormat; url: string };
type GitHubSpec = { id: string; format: SpecFormat; github: string; ref: string; path: string };
export type Spec = UrlSpec | GitHubSpec;

export type Company = {
  id: string;
  name: string;
  specs: Spec[];
  sitemaps: string[];
  /** Address parts for pages made by users or in bulk, such as "/marketplace/". */
  ignorePages?: string[];
  /** When set, only pages with one of these address parts are followed, such as "/us/" on a site that repeats itself for each country. */
  onlyPages?: string[];
  /** Public pages whose scripts are read, as a visitor who is not signed in. */
  scripts?: string[];
  /** Other hosts that serve the site's own scripts. Scripts from any other host are left out. */
  scriptHosts?: string[];
  /** Dated pages or feeds. An item that none of them mention is unannounced. */
  announcements: string[];
  /** Dated blogs and newsrooms. Only the title and summary of each post count, because a long article uses many ordinary words. */
  blogs?: string[];
};

const isFormat = literal<SpecFormat>("openapi", "sdk-api-md");
const isCompany = shape<Company>({
  id: isString,
  name: isString,
  specs: listOf(either(
    shape<UrlSpec>({ id: isString, format: isFormat, url: isString }),
    shape<GitHubSpec>({ id: isString, format: isFormat, github: isString, ref: isString, path: isString }),
  )),
  sitemaps: listOf(isString),
  ignorePages: optional(listOf(isString)),
  onlyPages: optional(listOf(isString)),
  scripts: optional(listOf(isString)),
  scriptHosts: optional(listOf(isString)),
  announcements: listOf(isString),
  blogs: optional(listOf(isString)),
});

export function specUrl(spec: Spec, ref?: string): string {
  return "url" in spec
    ? spec.url
    : `https://raw.githubusercontent.com/${spec.github}/${ref ?? spec.ref}/${spec.path}`;
}

export async function loadCompanies(path: string): Promise<Company[]> {
  const listed = parseJson(await Bun.file(path).text());
  if (!Array.isArray(listed)) throw new Error(`${path}: not a list of companies`);
  const companies: Company[] = [];
  const ids = new Set<string>();
  for (const [i, c] of listed.entries()) {
    if (!isCompany(c) || !c.name) throw new Error(`${path}: company ${i + 1} is incomplete, or a field has the wrong type`);
    if (!/^[a-z0-9-]+$/.test(c.id) || ids.has(c.id)) throw new Error(`${path}: bad or repeated id "${c.id}"`);
    if (!c.announcements.length && !c.blogs?.length) throw new Error(`${path}: ${c.id} needs at least one announcement source`);
    ids.add(c.id);
    companies.push(c);
  }
  return companies;
}
