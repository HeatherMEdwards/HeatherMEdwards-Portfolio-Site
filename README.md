# Heather M. Edwards

Portfolio site of writer and editor Heather M. Edwards.

**Live site:** https://heathermedwards.com

## Developer reference

See [AGENTS.md](AGENTS.md) for the workflow and conventions.

## Checks

Pull requests run two checks. Run them locally before pushing:

```sh
node scripts/check-images.mjs        # missing assets + oversized images
node scripts/check-images.mjs --unused   # also list unused files in assets/
node scripts/validate-jsonld.mjs     # JSON-LD structured data
```

To fix an oversized image (macOS; WebP needs `brew install webp`):

```sh
node scripts/optimize-image.mjs path/to/image.png --max 1200
node scripts/optimize-image.mjs "assets/Interviews and Features/clipping.jpg" --max 1600 --text
node scripts/optimize-image.mjs path/to/detailed-photo.jpg --max 1000 --webp   # still too big as JPEG
```

It updates the pages that use the image. See the Images section of [AGENTS.md](AGENTS.md).

