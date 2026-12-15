# Ticket / Issue Workflow

Follow this procedure when doing work on tickets. You may ask for guidance, but adhere to this workflow.

## 1. Find or create an issue

- **Look on GitHub for existing issues first.** Search the repo's Issues for one that matches the work.
- **Create a new issue only if no matching issue exists.** Do not open a duplicate.

## 2. Work on a branch

- **All work for an issue is done on a branch.** Do not make changes on `main`.
- Create a branch (e.g. from the issue number or a short description) and do the work there.

## 3. Never push to main

- **Never push directly to the main branch.** All changes go through a branch and then a pull request.

## 4. Pull requests

- **Open a pull request only when the user asks for one.** Do not open a PR unless they request it.

## 5. Mobile first

- **Design and update mobile first.** When creating or updating a page, start with the mobile viewport (e.g. ~375px) before desktop.
- Verify layout, tap targets, and font sizing at mobile widths before checking tablet and desktop breakpoints.

## 6. Images

GitHub Pages serves image files exactly as committed (Wix used to resize them automatically; nothing does now). Keep every image web-sized:

| Pages | Longest side | File size |
|---|---|---|
| Interviews (full-screen lightbox) | 1600px | 400 KB |
| All other pages | 1200px | 200 KB |

- **Before committing a new or changed image, run** `node scripts/optimize-image.mjs <file> --max <px>` (add `--text` for posters and press clippings, `--webp` for detailed photos that stay too big as JPEG). It resizes, compresses, strips camera metadata, and updates `src` and `width`/`height` on every page that uses the file.
- Photos are JPEG or WebP, never PNG. PNG is only for images that need transparency.
- **`node scripts/check-images.mjs` must pass.** It runs on every PR ("Image Check") and fails on missing files and oversized images. Add an exception to its config only with a one-line reason.

## Summary

1. Search GitHub issues → create issue only if none matches.
2. Do work on a branch, never on `main`.
3. Never push to `main`.
4. Open a PR only when the user asks for it.
5. Design and update mobile first.
6. Optimize images before committing; `check-images` must pass.
