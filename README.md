# care of TANNER — Issue 01

One file: `index.html`. Edit the CONTENT block at the top of the script — photos, reel posts, projects, world entries. Nothing below it needs touching.

- `img/800`, `img/1600` — web images (.webp) the site loads. Add both sizes with the same name. `img/2400` holds larger copies of the landing's wide photos, for computers (`big` in PHOTOS).
- `photos/` — full-size masters, not loaded by the site.
- `brand/` — the logo, in ink and bone.
- `fonts/` — TG Lipstick. Early Sans and Config Mono come from Typekit kit `ohy2syh`.
- `tools/forms.gs` — the Google script behind every form (runs under careoftanner@gmail.com): logs messages in a Sheet, emails them, and holds Add to Orbit entries for approval. Its web-app link is `FORMS` in index.html and approve.html.
- `approve.html` — the Orbit approval page the "Put this on Orbit?" email opens. Not linked from the site.
