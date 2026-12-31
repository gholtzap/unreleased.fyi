export type SpecFormat = "openapi" | "sdk-api-md";

/** A spec lives at a plain address, or in a GitHub repository whose history can be replayed. */
export type Spec = { id: string; format: SpecFormat } & (
  | { url: string }
  | { github: string; ref: string; path: string }
);

export type Company = {
  id: string;
  name: string;
  specs: Spec[];
  sitemaps: string[];
  /** Address parts for pages made by users or in bulk, such as "/marketplace/". */
  ignorePages?: string[];
  /** Public pages whose scripts are read, as a visitor who is not signed in. */
  scripts?: string[];
  /** Dated pages or feeds. An item that none of them mention is unannounced. */
  announcements: string[];
};

export function specUrl(spec: Spec, ref?: string): string {
  return "url" in spec
    ? spec.url
    : `https://raw.githubusercontent.com/${spec.github}/${ref ?? spec.ref}/${spec.path}`;
}

export async function loadCompanies(path: string): Promise<Company[]> {
  const companies = (await Bun.file(path).json()) as Company[];
  const ids = new Set<string>();
  for (const c of companies) {
    if (!/^[a-z0-9-]+$/.test(c.id ?? "") || ids.has(c.id)) throw new Error(`${path}: bad or repeated id "${c.id}"`);
    if (!c.name || !Array.isArray(c.specs) || !Array.isArray(c.sitemaps)) throw new Error(`${path}: ${c.id} is incomplete`);
    if (!c.announcements?.length) throw new Error(`${path}: ${c.id} needs at least one announcement source`);
    ids.add(c.id);
  }
  return companies;
}
