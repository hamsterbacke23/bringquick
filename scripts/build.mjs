#!/usr/bin/env node
// Static site generator for the recipe collection.
// Reads recipes/*.md, writes static HTML (incl. JSON-LD) into dist/.
// ESM, Node builtins only — no npm dependencies.

import { readdir, readFile, writeFile, mkdir, rm, cp, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RECIPES_DIR = path.join(ROOT, "recipes");
const ADMIN_DIR = path.join(ROOT, "admin");
const DIST_DIR = path.join(ROOT, "dist");

const SITE_TITLE = "Rezepte";
const SITE_DESCRIPTION = "Eine kleine, schnelle Rezeptsammlung – jedes Rezept lässt sich mit einem Tap zu Bring! hinzufügen.";

function minutesToIso8601Duration(minutes) {
  if (!minutes || minutes <= 0) return null;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  let out = "PT";
  if (hours) out += `${hours}H`;
  if (rest || !hours) out += `${rest}M`;
  return out;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Escapes JSON so it is safe to embed inside a <script> tag.
function jsonLdSafe(value) {
  return JSON.stringify(value, null, 2).replace(/</g, "\\u003c");
}

// Recipes are plain-text/Markdown so ingredient and step lists can be
// pasted straight from wherever they were copied — no quoting, no commas.
// Format:
//
//   Title: ...
//   Description: ...
//   Servings: 4
//   Prep: 20
//   Cook: 20
//   Category: ...
//   Cuisine: ...
//   Image:
//
//   ## Zutaten
//   600 g Schweinenacken, in Streifen
//   2 Zwiebeln, in Streifen
//
//   ## Zubereitung
//   Fleisch marinieren: ...
//   Tzatziki vorbereiten: ...
//
//   ## Notizen
//   Freitext.
//
// Section headings accept a few common aliases (DE/EN). Leading "-", "*",
// "•" bullets and "1." / "1)" numbering on list lines are stripped
// automatically, so pasted lists work whether they came with bullets,
// numbers, or neither.

const SECTION_ALIASES = {
  zutaten: "ingredients",
  ingredients: "ingredients",
  zubereitung: "instructions",
  anleitung: "instructions",
  schritte: "instructions",
  instructions: "instructions",
  notizen: "notes",
  notes: "notes",
  hinweise: "notes",
};

function stripListMarker(line) {
  return line.replace(/^[-*•]\s+/, "").replace(/^\d+[.)]\s+/, "").trim();
}

function parseRecipeMarkdown(raw, slug) {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");

  const meta = {};
  const lists = { ingredients: [], instructions: [] };
  const notesLines = [];
  let section = "meta";

  for (const rawLine of lines) {
    const headingMatch = rawLine.trim().match(/^#{1,3}\s*(.+?)\s*$/);
    if (headingMatch) {
      const alias = SECTION_ALIASES[headingMatch[1].toLowerCase()];
      if (alias) {
        section = alias;
        continue;
      }
    }

    if (section === "meta") {
      const line = rawLine.trim();
      if (!line) continue;
      const kv = line.match(/^([A-Za-zÄÖÜäöü]+)\s*:\s*(.*)$/);
      if (kv) meta[kv[1].toLowerCase()] = kv[2].trim();
      continue;
    }

    if (section === "notes") {
      notesLines.push(rawLine.trim());
      continue;
    }

    const cleaned = stripListMarker(rawLine.trim());
    if (cleaned) lists[section].push(cleaned);
  }

  if (!meta.title) {
    throw new Error(`Recipe "${slug}.md" is missing a "Title:" line.`);
  }
  if (lists.ingredients.length === 0) {
    throw new Error(`Recipe "${slug}.md" has no ingredients under "## Zutaten".`);
  }
  if (lists.instructions.length === 0) {
    throw new Error(`Recipe "${slug}.md" has no steps under "## Zubereitung".`);
  }

  return {
    slug,
    title: meta.title,
    description: meta.description || "",
    servings: meta.servings ? parseInt(meta.servings, 10) : undefined,
    prepMinutes: meta.prep ? parseInt(meta.prep, 10) : undefined,
    cookMinutes: meta.cook ? parseInt(meta.cook, 10) : undefined,
    category: meta.category || undefined,
    cuisine: meta.cuisine || undefined,
    image: meta.image || "",
    ingredients: lists.ingredients,
    instructions: lists.instructions,
    notes: notesLines.filter(Boolean).join(" "),
  };
}

async function loadRecipes() {
  const files = (await readdir(RECIPES_DIR)).filter(
    (f) => f.endsWith(".md") && !f.startsWith("_")
  );
  const recipes = [];
  for (const file of files) {
    const raw = await readFile(path.join(RECIPES_DIR, file), "utf8");
    const slug = path.basename(file, ".md");
    recipes.push(parseRecipeMarkdown(raw, slug));
  }
  recipes.sort((a, b) => a.title.localeCompare(b.title, "de"));
  return recipes;
}

function buildRecipeJsonLd(recipe) {
  const prepTime = minutesToIso8601Duration(recipe.prepMinutes);
  const cookTime = minutesToIso8601Duration(recipe.cookMinutes);
  const totalMinutes = (recipe.prepMinutes || 0) + (recipe.cookMinutes || 0);
  const totalTime = minutesToIso8601Duration(totalMinutes);

  const ld = {
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: recipe.title,
    description: recipe.description || "",
    recipeYield: recipe.servings ? `${recipe.servings} Portionen` : undefined,
    prepTime: prepTime || undefined,
    cookTime: cookTime || undefined,
    totalTime: totalTime || undefined,
    recipeCategory: recipe.category || undefined,
    recipeCuisine: recipe.cuisine || undefined,
    image: recipe.image ? [recipe.image] : undefined,
    recipeIngredient: recipe.ingredients || [],
    recipeInstructions: (recipe.instructions || []).map((step) => ({
      "@type": "HowToStep",
      text: step,
    })),
  };

  // Drop undefined keys so they don't show up as "undefined" in the JSON-LD.
  for (const key of Object.keys(ld)) {
    if (ld[key] === undefined) delete ld[key];
  }
  return ld;
}

const PAGE_STYLE = `
  :root {
    color-scheme: light dark;
    --ink: #10201c;
    --ink-soft: #46564f;
    --bg: #f4f7f3;
    --surface: #ffffff;
    --border: #dbe4dc;
    --brand: #0f6d4c;
    --brand-dark: #0a4d36;
    --accent: #ff5a36;
    --accent-dark: #d6431f;
    --accent-contrast: #fffaf6;
    --chip-bg: #e7f1e9;
    --chip-ink: #0f6d4c;
    --radius: 16px;
    --shadow: 0 8px 24px rgba(16, 32, 28, 0.08);
    --font-heading: "Space Grotesk", "Avenir Next", "Segoe UI", system-ui, sans-serif;
    --font-body: "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
  }

  @media (prefers-color-scheme: dark) {
    :root {
      --ink: #eef3ee;
      --ink-soft: #b6c4bc;
      --bg: #0f1613;
      --surface: #16201b;
      --border: #263630;
      --brand: #4fd399;
      --brand-dark: #2fa877;
      --accent: #ff7a52;
      --accent-dark: #ff5a36;
      --accent-contrast: #1a0d08;
      --chip-bg: #1d2b24;
      --chip-ink: #7fe0b3;
      --shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    }
  }

  * { box-sizing: border-box; }

  html { -webkit-text-size-adjust: 100%; }

  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-body);
    line-height: 1.55;
    font-size: 17px;
  }

  a { color: var(--brand-dark); }
  @media (prefers-color-scheme: dark) { a { color: var(--brand); } }

  h1, h2, h3 {
    font-family: var(--font-heading);
    font-weight: 700;
    line-height: 1.15;
    letter-spacing: -0.01em;
    color: var(--ink);
  }

  .wrap {
    max-width: 760px;
    margin: 0 auto;
    padding: 0 20px 64px;
  }

  header.site-header {
    padding: 28px 20px 20px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
  }

  header.site-header .wrap {
    padding: 0;
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }

  .brand {
    font-family: var(--font-heading);
    font-weight: 700;
    font-size: 1.3rem;
    text-decoration: none;
    color: var(--ink);
  }

  .brand span { color: var(--brand); }

  .admin-link {
    font-size: 0.85rem;
    font-weight: 600;
    text-decoration: none;
    color: var(--chip-ink);
    background: var(--chip-bg);
    border-radius: 999px;
    padding: 6px 14px;
    white-space: nowrap;
  }
  .admin-link:hover { color: var(--accent); }

  .tagline {
    margin: 4px 0 0;
    color: var(--ink-soft);
    font-size: 0.95rem;
  }

  .back-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.95rem;
    text-decoration: none;
    color: var(--ink-soft);
    margin: 24px 0 8px;
  }
  .back-link:hover { color: var(--brand-dark); }

  main { padding-top: 8px; }

  .hero h1 {
    font-size: clamp(1.7rem, 5vw, 2.4rem);
    margin: 4px 0 10px;
  }

  .hero p.description {
    color: var(--ink-soft);
    font-size: 1.05rem;
    margin: 0 0 18px;
  }

  .meta-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 0 0 22px;
  }

  .chip {
    background: var(--chip-bg);
    color: var(--chip-ink);
    border-radius: 999px;
    padding: 6px 14px;
    font-size: 0.85rem;
    font-weight: 600;
    white-space: nowrap;
  }

  .bring-button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    width: 100%;
    background: var(--accent);
    color: var(--accent-contrast);
    font-family: var(--font-heading);
    font-weight: 700;
    font-size: 1.05rem;
    text-decoration: none;
    padding: 16px 20px;
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    margin: 4px 0 32px;
    transition: transform 0.12s ease, background 0.12s ease;
  }

  .bring-button:hover { background: var(--accent-dark); transform: translateY(-1px); }
  .bring-button:active { transform: translateY(0); }

  .bring-button .icon {
    width: 22px;
    height: 22px;
    flex: none;
  }

  section.block {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 22px 22px 26px;
    margin-bottom: 20px;
  }

  section.block h2 {
    font-size: 1.15rem;
    margin: 0 0 14px;
  }

  ul.ingredients {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 10px;
  }

  ul.ingredients li {
    display: flex;
    gap: 10px;
    align-items: flex-start;
    padding-bottom: 10px;
    border-bottom: 1px dashed var(--border);
  }
  ul.ingredients li:last-child { border-bottom: none; padding-bottom: 0; }

  ul.ingredients li::before {
    content: "";
    flex: none;
    width: 8px;
    height: 8px;
    margin-top: 8px;
    border-radius: 2px;
    background: var(--brand);
  }

  ol.steps {
    list-style: none;
    margin: 0;
    padding: 0;
    counter-reset: step;
    display: grid;
    gap: 18px;
  }

  ol.steps li {
    counter-increment: step;
    display: grid;
    grid-template-columns: 34px 1fr;
    gap: 14px;
  }

  ol.steps li::before {
    content: counter(step);
    font-family: var(--font-heading);
    font-weight: 700;
    color: var(--brand-dark);
    background: var(--chip-bg);
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.95rem;
  }
  @media (prefers-color-scheme: dark) {
    ol.steps li::before { color: var(--brand); }
  }

  .notes {
    color: var(--ink-soft);
    font-size: 0.95rem;
  }

  footer.site-footer {
    text-align: center;
    color: var(--ink-soft);
    font-size: 0.85rem;
    padding: 28px 20px 40px;
  }

  /* index page */
  .recipe-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 16px;
    margin-top: 24px;
  }

  @media (min-width: 620px) {
    .recipe-grid { grid-template-columns: 1fr 1fr; }
  }

  .recipe-card {
    display: block;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 20px;
    text-decoration: none;
    color: var(--ink);
    box-shadow: var(--shadow);
    transition: transform 0.12s ease;
  }
  .recipe-card:hover { transform: translateY(-2px); }

  .recipe-card h2 {
    font-size: 1.15rem;
    margin: 0 0 8px;
  }

  .recipe-card p {
    color: var(--ink-soft);
    font-size: 0.92rem;
    margin: 0 0 12px;
  }

  .recipe-card .meta-row { margin-bottom: 0; }
`;

const BRING_ICON_SVG = `<svg class="icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <path d="M6 8h12l-1.2 11a2 2 0 0 1-2 1.8H9.2a2 2 0 0 1-2-1.8L6 8Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
  <path d="M9 8V6a3 3 0 0 1 6 0v2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

function bringButtonHtml() {
  return `<a class="bring-button" id="bring-link" href="#" rel="noopener" data-bring-button>
        ${BRING_ICON_SVG}
        <span>Zu Bring! hinzufügen</span>
      </a>
      <script>
        (function () {
          var link = document.currentScript.previousElementSibling;
          var pageUrl = window.location.href.split("#")[0];
          link.href = "https://api.getbring.com/rest/bringrecipes/deeplink?url=" + encodeURIComponent(pageUrl) + "&source=web";
        })();
      </script>`;
}

function pageShell({ title, description, bodyPath, adminPath, jsonLd, content }) {
  const jsonLdBlock = jsonLd
    ? `<script type="application/ld+json">\n${jsonLdSafe(jsonLd)}\n    </script>`
    : "";
  return `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <style>${PAGE_STYLE}</style>
  ${jsonLdBlock}
</head>
<body>
  <header class="site-header">
    <div class="wrap">
      <a class="brand" href="${bodyPath}">${SITE_TITLE.slice(0, -1)}<span>${SITE_TITLE.slice(-1)}</span></a>
      <a class="admin-link" href="${adminPath}">+ Neues Rezept</a>
    </div>
  </header>
  <div class="wrap">
${content}
  </div>
  <footer class="site-footer">
    Statisch gebaut &amp; auf GitHub Pages gehostet.
  </footer>
</body>
</html>
`;
}

function formatMinutes(mins) {
  if (!mins) return null;
  if (mins < 60) return `${mins} Min.`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} Std. ${m} Min.` : `${h} Std.`;
}

function renderRecipePage(recipe) {
  const jsonLd = buildRecipeJsonLd(recipe);
  const totalMinutes = (recipe.prepMinutes || 0) + (recipe.cookMinutes || 0);

  const chips = [];
  if (recipe.servings) chips.push(`${recipe.servings} Portionen`);
  if (recipe.prepMinutes) chips.push(`Vorbereitung ${formatMinutes(recipe.prepMinutes)}`);
  if (recipe.cookMinutes) chips.push(`Kochzeit ${formatMinutes(recipe.cookMinutes)}`);
  if (totalMinutes) chips.push(`Gesamt ${formatMinutes(totalMinutes)}`);
  if (recipe.category) chips.push(recipe.category);
  if (recipe.cuisine) chips.push(recipe.cuisine);

  const chipsHtml = chips.map((c) => `<span class="chip">${escapeHtml(c)}</span>`).join("\n        ");

  const imageHtml = recipe.image
    ? `<img src="${escapeHtml(recipe.image)}" alt="${escapeHtml(recipe.title)}" style="width:100%;border-radius:var(--radius);margin-bottom:18px;box-shadow:var(--shadow);" />`
    : "";

  const ingredientsHtml = (recipe.ingredients || [])
    .map((ing) => `<li>${escapeHtml(ing)}</li>`)
    .join("\n          ");

  const stepsHtml = (recipe.instructions || [])
    .map((step) => `<li><span>${escapeHtml(step)}</span></li>`)
    .join("\n          ");

  const notesHtml = recipe.notes
    ? `<section class="block">
        <h2>Notizen</h2>
        <p class="notes">${escapeHtml(recipe.notes)}</p>
      </section>`
    : "";

  const content = `    <a class="back-link" href="../index.html">&larr; Alle Rezepte</a>
    <main>
      <div class="hero">
        ${imageHtml}
        <h1>${escapeHtml(recipe.title)}</h1>
        <p class="description">${escapeHtml(recipe.description || "")}</p>
        <div class="meta-row">
        ${chipsHtml}
        </div>
      </div>

      ${bringButtonHtml()}

      <section class="block">
        <h2>Zutaten</h2>
        <ul class="ingredients">
          ${ingredientsHtml}
        </ul>
      </section>

      <section class="block">
        <h2>Zubereitung</h2>
        <ol class="steps">
          ${stepsHtml}
        </ol>
      </section>

      ${notesHtml}
    </main>`;

  return pageShell({
    title: `${recipe.title} · ${SITE_TITLE}`,
    description: recipe.description || recipe.title,
    bodyPath: "../index.html",
    adminPath: "../admin/index.html",
    jsonLd,
    content,
  });
}

function renderIndexPage(recipes) {
  const cards = recipes
    .map((recipe) => {
      const chips = [];
      if (recipe.servings) chips.push(`${recipe.servings} Portionen`);
      const totalMinutes = (recipe.prepMinutes || 0) + (recipe.cookMinutes || 0);
      if (totalMinutes) chips.push(formatMinutes(totalMinutes));
      if (recipe.category) chips.push(recipe.category);

      const chipsHtml = chips.map((c) => `<span class="chip">${escapeHtml(c)}</span>`).join("");

      return `      <a class="recipe-card" href="./${recipe.slug}/index.html">
        <h2>${escapeHtml(recipe.title)}</h2>
        <p>${escapeHtml(recipe.description || "")}</p>
        <div class="meta-row">${chipsHtml}</div>
      </a>`;
    })
    .join("\n");

  const content = `    <main>
      <div class="hero">
        <h1>${SITE_TITLE}</h1>
        <p class="description">${escapeHtml(SITE_DESCRIPTION)}</p>
      </div>
      <div class="recipe-grid">
${cards}
      </div>
    </main>`;

  return pageShell({
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    bodyPath: "./index.html",
    adminPath: "./admin/index.html",
    jsonLd: null,
    content,
  });
}

async function build() {
  await rm(DIST_DIR, { recursive: true, force: true });
  await mkdir(DIST_DIR, { recursive: true });

  const recipes = await loadRecipes();

  for (const recipe of recipes) {
    const recipeDir = path.join(DIST_DIR, recipe.slug);
    await mkdir(recipeDir, { recursive: true });
    await writeFile(path.join(recipeDir, "index.html"), renderRecipePage(recipe), "utf8");
  }

  await writeFile(path.join(DIST_DIR, "index.html"), renderIndexPage(recipes), "utf8");

  const adminExists = await access(ADMIN_DIR).then(() => true).catch(() => false);
  if (adminExists) {
    await cp(ADMIN_DIR, path.join(DIST_DIR, "admin"), { recursive: true });
  }

  console.log(`Built ${recipes.length} recipe page(s) into ${path.relative(ROOT, DIST_DIR)}/`);
}

build().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
