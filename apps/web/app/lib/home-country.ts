// Which country the home page opens with (TASK-0633). Mining news is local in a way most news is not: someone working in
// Argentina first needs Argentina's notices, companies and projects. The reader's own choice is kept in this browser
// only; without one, the device's time zone suggests a country. No address is looked up and nothing is sent anywhere.
export const HOME_COUNTRY_KEY = "amp-home-country";
/** The stored value for “open with the whole world”: a reader who said so is not asked again. */
export const WORLD = "world";

export function readHomeCountry(): string | null {
  try {
    const value = window.localStorage.getItem(HOME_COUNTRY_KEY);
    return value && (value === WORLD || /^[A-Z]{2}$/.test(value)) ? value : null;
  } catch {
    return null;
  }
}

/** The reader's province or state inside the chosen country (TASK-0636), e.g. "CN-XJ"; kept in this browser only. */
export const HOME_PROVINCE_KEY = "amp-home-province";

export function readHomeProvince(country: string): string | null {
  try {
    const value = window.localStorage.getItem(HOME_PROVINCE_KEY);
    return value?.startsWith(`${country}-`) && /^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** An empty value forgets the province. */
export function writeHomeProvince(value: string): void {
  try {
    if (value) window.localStorage.setItem(HOME_PROVINCE_KEY, value);
    else window.localStorage.removeItem(HOME_PROVINCE_KEY);
  } catch {
    // Private mode: the choice lasts for this page view.
  }
}

export function writeHomeCountry(value: string): void {
  try {
    window.localStorage.setItem(HOME_COUNTRY_KEY, value);
  } catch {
    // Private mode: the choice lasts for this page view.
  }
}

/** The device's IANA time zone name, or null where the browser does not say. */
export function deviceZone(): string | null {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * The countries the home page can open with. Owner 2026-11-13: “先开始从中国和阿根廷就可以了”. A country joins when its
 * sources are deep enough that its own block is worth opening with; everyone else opens with the world.
 */
export const HOME_COUNTRIES: readonly string[] = ["CN", "AR"];

/** Their time zones (zones.ts has every country's), so a page can tell at once whether the reader's own is among them. */
const HOME_ZONES: Readonly<Record<string, string>> = {
  CN: "Asia/(?:Shanghai|Urumqi|Chongqing|Chungking|Harbin|Kashgar)|PRC",
  AR: "America/(?:Argentina/.+|Buenos_Aires|Catamarca|Cordoba|Jujuy|Mendoza)",
};

export type HomeCountry = { code: string | null; chosen: boolean };

export function homeCountryOf(stored: string | null, zone: string | null): HomeCountry {
  if (stored) return { code: HOME_COUNTRIES.includes(stored) ? stored : null, chosen: true };
  return { code: HOME_COUNTRIES.find((code) => new RegExp(`^(?:${HOME_ZONES[code]})$`).test(zone ?? "")) ?? null, chosen: false };
}
/** resolveHomeCountry() without waiting. */
export const homeCountry = (): HomeCountry => homeCountryOf(readHomeCountry(), deviceZone());

/**
 * The same question asked before the first paint, by a script inside the element that will hold the country's news: where
 * there is a country, the element is marked `data-expected`, and can keep the room the news will need (TASK-1043).
 */
export const HOME_COUNTRY_BOOT_SCRIPT = `(function(){var s='',z='';try{s=localStorage.getItem('${HOME_COUNTRY_KEY}')||''}catch(e){}try{z=new Intl.DateTimeFormat().resolvedOptions().timeZone||''}catch(e){}if(/^(?:${WORLD}|[A-Z]{2})$/.test(s)?/^(?:${HOME_COUNTRIES.join("|")})$/.test(s):/^(?:${Object.values(HOME_ZONES).join("|").replaceAll("/", "\\/")})$/.test(z))document.currentScript.parentNode.setAttribute('data-expected','')})()`;

/** The reader's choice, else the time zone's country; `chosen` says which. A stored “world” is a choice of no country. */
export async function resolveHomeCountry(): Promise<HomeCountry> {
  const stored = readHomeCountry();
  if (stored) return { code: HOME_COUNTRIES.includes(stored) ? stored : null, chosen: true };
  const { countryOfZone } = await import("./zones.ts");
  const guess = countryOfZone(deviceZone());
  return { code: guess && HOME_COUNTRIES.includes(guess) ? guess : null, chosen: false };
}
