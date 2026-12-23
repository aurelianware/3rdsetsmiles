import test from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { onRequest as canonicalize } from "../functions/_middleware.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let built = false;
function page(relative) {
  if (!built) { execSync("npm run build", { cwd: root, stdio: "pipe" }); built = true; }
  return readFileSync(path.join(root, "_site", relative), "utf8");
}

async function redirected(url) {
  return canonicalize({ request: new Request(url), next: () => new Response("ok") });
}

test("canonical middleware normalizes host, HTTPS, slash, path, and query in one 301", async () => {
  const response = await redirected("http://3rdsetsmiles.com/special-offers?utm_source=test");
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), "https://www.3rdsetsmiles.com/special-offers/?utm_source=test");
});

test("canonical middleware leaves canonical pages and function endpoints alone", async () => {
  assert.equal((await redirected("https://www.3rdsetsmiles.com/services/dental-implants/")).status, 200);
  assert.equal((await redirected("https://www.3rdsetsmiles.com/booking-availability?from=x")).status, 200);
});

test("canonical middleware adds no redirect hop for an already-canonical URL with a query", async () => {
  const response = await redirected("https://www.3rdsetsmiles.com/contact/?utm_source=test");
  assert.equal(response.status, 200);
});

test("pages.dev hosts are served with X-Robots-Tag: noindex; production and local are not", async () => {
  for (const host of ["3rdsetsmiles.pages.dev", "abc123.3rdsetsmiles.pages.dev"]) {
    const response = await redirected(`https://${host}/services/`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-robots-tag"), "noindex", host);
  }
  assert.equal((await redirected("https://www.3rdsetsmiles.com/services/")).headers.get("x-robots-tag"), null);
  assert.equal((await redirected("http://localhost:8788/services/")).headers.get("x-robots-tag"), null);
});

const priorities = [
  ["special-offers/index.html", "$49 New Patient Special in Tempe, AZ – Exam &amp; X-Rays", "$49 New Patient Dental", "/book/?appointmentType=new-patient&amp;source=new-patient-offer"],
  ["services/emergency-dentistry/index.html", "Emergency Dentist in Tempe, AZ | 3rd Set Smiles", "Emergency Dentist in <span>Tempe, AZ</span>", "/book/?appointmentType=emergency&amp;source=emergency"],
  ["services/cosmetic-dentistry/index.html", "Cosmetic Dentist in Tempe, AZ | 3rd Set Smiles", "Cosmetic Dentistry <span>in Tempe, AZ</span>", "/book/?appointmentType=cosmetic-consult&amp;source=cosmetic"],
  ["services/dental-implants/index.html", "Dental Implants in Tempe, AZ | 3rd Set Smiles", "Dental Implants <span>in Tempe, AZ</span>", "/book/?appointmentType=implant-consult&amp;source=implants"],
];

test("priority pages have unique intent metadata, self-canonicals, one H1, and booking CTAs", () => {
  const titles = new Set();
  for (const [file, title, h1, booking] of priorities) {
    const html = page(file);
    assert.ok(html.includes(`<title>${title}</title>`), `${file} title`);
    assert.match(html, /<meta name="description" content="[^"]+">/);
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
    assert.ok(html.includes(h1));
    assert.ok(html.includes(`href="${booking}"`));
    assert.match(html, /<link rel="canonical" href="https:\/\/www\.3rdsetsmiles\.com\/.+\/">/);
    titles.add(title);
  }
  assert.equal(titles.size, priorities.length);
});

test("sitemap contains canonical priority URLs and excludes demo or redirect URLs", () => {
  const xml = page("sitemap.xml");
  for (const url of ["/special-offers/", "/services/emergency-dentistry/", "/services/cosmetic-dentistry/", "/services/dental-implants/"])
    assert.ok(xml.includes(`<loc>https://www.3rdsetsmiles.com${url}</loc>`));
  assert.ok(!xml.includes("/hero-demo"));
  assert.ok(!xml.includes("/patient-resources"));
  const urls = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
  assert.equal(new Set(urls).size, urls.length);
  assert.ok(urls.every((url) => url.startsWith("https://www.3rdsetsmiles.com/") && (url.endsWith("/") || url.endsWith(".xml"))));
});

test("demo content has no generated production page or redirect", () => {
  const redirects = page("_redirects");
  assert.ok(!redirects.includes("hero-demo"));
  assert.throws(() => readFileSync(path.join(root, "_site", "hero-demo", "variation-10", "index.html")));
});

test("old-site pages forward to their current equivalents, with or without a slash", async () => {
  const rules = page("_redirects").split("\n").map((line) => line.trim().split(/\s+/));
  for (const [from, to] of [
    ["/patient-resources/", "/new-patients/"],
    ["/about-us/meet-our-doctor/", "/about/"],
  ]) {
    assert.deepEqual(rules.find(([source]) => source === from), [from, to, "301"]);
    assert.ok(page(`${to.slice(1)}index.html`), `${to} exists`);
    // The middleware adds the slash first, so the slashless URL reaches the same rule.
    const slashless = await redirected(`https://www.3rdsetsmiles.com${from.slice(0, -1)}`);
    assert.equal(slashless.headers.get("location"), `https://www.3rdsetsmiles.com${from}`);
  }
});

test("retired hero-demo URLs answer 410 Gone in one response, never a redirect", async () => {
  for (const url of [
    "https://www.3rdsetsmiles.com/hero-demo/variation-8",
    "https://www.3rdsetsmiles.com/hero-demo/variation-11/",
    "http://3rdsetsmiles.com/hero-demo/variation-12",
    "https://www.3rdsetsmiles.com/hero-demo",
  ]) {
    const response = await redirected(url);
    assert.equal(response.status, 410, url);
    assert.equal(response.headers.get("location"), null, url);
  }
  // A real page whose slug merely starts with the same letters is untouched.
  assert.equal((await redirected("https://www.3rdsetsmiles.com/hero-demos-not-retired/")).status, 200);
});

test("booking intent is matched only against live appointment types", () => {
  const script = page("assets/js/booking.js");
  assert.ok(script.includes('get("appointmentType")'));
  assert.ok(script.includes("slots.find(intentMatch)"));
  assert.ok(script.includes("type.value = intendedSlot.appointmentTypeCode"));
  assert.ok(!script.includes("appointmentTypeId"));
});

test("Dentist JSON-LD carries local-business fields and the $49 new-patient offer", () => {
  const ld = [...page("index.html").matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1]));
  const dentist = ld.find((o) => o["@type"] === "Dentist");
  for (const key of ["name", "telephone", "address", "priceRange", "paymentAccepted", "openingHoursSpecification"])
    assert.ok(dentist[key], `Dentist.${key} is set`);
  assert.equal(dentist.founder.name, "Dr. Matthew Phillips");
  assert.equal(dentist.founder.honorificSuffix, "DDS");
  assert.equal(dentist.makesOffer.price, "49.00");
  assert.equal(dentist.makesOffer.priceCurrency, "USD");
});

test("doctor pages name Dr. Matthew Phillips, DDS in the title and H1", () => {
  for (const file of ["about/index.html", "blog/authors/dr-matthew-phillips/index.html"]) {
    const html = page(file);
    assert.match(html, /<title>Dr\. Matthew Phillips, DDS[^<]*<\/title>/, `${file} title`);
    assert.match(html, /<h1>Dr\. Matthew Phillips, (?:<span>)?DDS/, `${file} H1`);
  }
});

test("/book/ explains the $49 new-patient special under its own H2", () => {
  const html = page("book/index.html");
  assert.match(html, /<h2 id="new-patient-special">\$49 New Patient Special in Tempe, AZ<\/h2>/);
  assert.match(html, /<meta name="description" content="[^"]*\$49[^"]*">/);
});

test("twitter:title matches the localized <title> on service pages", () => {
  const html = page("services/cosmetic-dentistry/index.html");
  const title = html.match(/<title>([^<]+)<\/title>/)[1];
  assert.ok(html.includes(`<meta name="twitter:title" content="${title}">`));
});

test("responses send HSTS so browsers stop requesting http://", () => {
  const headers = readFileSync(path.join(root, "src", "_headers"), "utf8");
  assert.match(headers, /Strict-Transport-Security: max-age=\d{7,}/);
});

test("/book/ $49 section repeats the offer's limitations and uses allowlisted analytics sources", () => {
  const html = page("book/index.html");
  const section = html.slice(html.indexOf('id="new-patient-special"'), html.indexOf("</section>", html.indexOf('id="new-patient-special"')));
  for (const term of ["Excludes deep (periodontal) cleanings", "Cannot be combined with insurance benefits", "Subject to change"])
    assert.ok(section.includes(term), `offer terms include: ${term}`);
  assert.ok(section.includes("source=new-patient-offer"), "offer link reuses the new-patient-offer source");
  assert.doesNotMatch(section, /data-source="(?!new-patient-offer")/, "no un-allowlisted data-source");
});

test("key landing pages keep search-length titles and descriptions that name Tempe", () => {
  const files = ["index.html", "about/index.html", "blog/authors/dr-matthew-phillips/index.html",
    "special-offers/index.html", "new-patients/index.html", "book/index.html", "contact/index.html",
    "veterans/index.html", "insurance-financing/index.html", "services/index.html",
    ...readdirSync(path.join(root, "src", "services")).filter((f) => f.endsWith(".njk") && f !== "index.njk")
      .map((f) => `services/${f.replace(/\.njk$/, "")}/index.html`)];
  const decode = (s) => s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  for (const file of files) {
    const html = page(file);
    const title = decode(html.match(/<title>([^<]+)<\/title>/)[1]);
    const description = decode(html.match(/<meta name="description" content="([^"]+)">/)[1]);
    assert.ok(title.length <= 62, `${file} title is ${title.length} chars: ${title}`);
    assert.ok(description.length <= 158, `${file} description is ${description.length} chars`);
    assert.match(title + description, /Tempe/, `${file} names Tempe`);
  }
});

test("no page shows escaped HTML (e.g. a link inside an FAQ answer printed as text)", () => {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".html") ? [path.join(dir, e.name)] : []);
  for (const file of walk(path.join(root, "_site"))) {
    const html = readFileSync(file, "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
    assert.doesNotMatch(html, /&lt;\/?(a|strong|em|br)\b/, `${path.relative(root, file)} shows escaped HTML`);
  }
  const dentures = page("services/dentures/index.html");
  assert.match(dentures, /<div class="faq-answer"><p>[^<]*<a href='\/insurance-financing\/'>insurance &amp; financing<\/a>/);
});

test("Spanish page is marked Spanish, carries real prices, and is linked from every page", () => {
  const html = page("es/index.html");
  assert.match(html, /<html lang="es">/);
  assert.match(html, /<meta property="og:locale" content="es_US">/);
  const title = html.match(/<title>([^<]+)<\/title>/)[1];
  assert.match(title, /Tempe/); assert.match(title, /español/);
  assert.ok(title.length <= 62, `title is ${title.length} chars`);
  for (const price of ["$9,999", "$12,000", "$18,000", "$35,000", "$59", "$49"]) assert.ok(html.includes(price), price);
  assert.match(html, /911/);
  assert.doesNotMatch(html, /\{\{|\{%/);
  // English pages keep lang="en" and link to /es/ from the footer.
  const home = page("index.html");
  assert.match(home, /<html lang="en">/);
  assert.match(home, /href="\/es\/"/);
  // Dr. Phillips' languages appear in the practice JSON-LD.
  const ld = [...home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.deepEqual(ld.find((o) => o["@type"] === "Dentist").founder.knowsLanguage, ["English", "Spanish"]);
});
