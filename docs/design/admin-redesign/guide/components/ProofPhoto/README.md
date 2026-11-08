# ProofPhoto

Proof-of-purchase photos on a claim: small thumbnails that open a full-size viewer, each with a download button.

## When to use

- In the claim panel's details, on the "Proof of purchase" row, with one thumbnail for each photo the member uploaded.
- In the viewer, to read the whole photo, with who uploaded it, when, and the file name.

Not for:

- Editing, cropping or marking up a photo. The viewer only shows and saves it.
- A claim with no proof. Show the plain line "No proof attached" instead.

## What you provide

Thumbnails (one per photo, read from the claim's proof line, such as "2 photos · order page, payment slip")

- `label`: the kind of proof with a capital first letter. Examples: "Order page", "Payment slip".
- `src`: the image URL.
- `viewLabel`: the thumbnail's name. Example: "View order page photo".
- `view`: opens the viewer for that photo.
- `saveLabel`: the download button's name. Example: "Save order page photo".
- `save`: downloads the photo. The approved pages leave this as a no-op, so wire it before build.

Viewer (one photo at a time)

- `title`: the proof kind and the brand. Example: "Payment slip · Shopee TH".
- `meta`: who uploaded it, when, and the file name. Example: "Uploaded by the member · 14/10/2026 · 20:41 · payment-slip.webp".
- `src`: the image URL. Shown 300px wide, or narrower on a small screen.
- `close`: closes the viewer.
- `saveLabel` and `save`: the Save photo button. The same no-op applies.

## Anatomy and sizes

Proof row (in the claim details)

- Label column 128px, `ink-muted`. The value column is flexible and wraps, with 8px gaps and 4px vertical padding.

Thumbnail (one per photo)

- Column, 100px wide, 4px gap between the image and its label row.
- Image button: 100 × 76 px, `radius-md` (8px), 1px `line` border, `subtle` fill, clipped, zoom-in cursor.
- Image: fills the button, `object-fit: cover`, `object-position: top`.
- Label row: `caption` (12/16), `ink-muted`, 2px gap. The label wraps if it must.
- Download button: 24 × 24 px, `radius-sm` (6px), transparent, `ink-muted`, 14px icon.

Viewer

- Drawn in the kit Dialog (#5467, founder 4 Nov 2026: the standard look), 560px wide, so it takes the shell's head, body and footer padding, its 36px buttons and its rules: drawn at the body, Tab wraps inside it, a press on the dimmed page is held, focus goes in on the footer's Close (the body holds only the photo) and back to the thumbnail, and Escape is heard before a claim panel behind it.
- Title: the Dialog's `h2`. Meta (who uploaded it, when, the file name): the Dialog's subtitle.
- Body: the photo on a `subtle` fill, padding 20px, `radius-lg`. Photo: 300px wide, `radius-lg` (10px), 1px `line` border, no shadow. The source's soft shadow has no themed token, and a light shadow reads as a halo in dark.
- Footer: Close (secondary) and Save photo (primary, with a download icon), the kit's buttons.

## States

- Thumbnail: default. A click opens the viewer for that photo.
- Viewer open: one photo at a time, in the kit Dialog over its dimmed page. In the frame it opens and leaves with the Dialog's motion (#5709 M2); focus is back on the thumbnail at once, and the leaving viewer is inert and hidden from assistive tech while it fades.
- No proof: the row reads "No proof attached" in `ink-muted`, with no thumbnails.

## Do / Don't

- Do label each thumbnail with its proof kind, such as "Order page" or "Payment slip".
- Do show the upload date, time and file name in the viewer's meta line.
- Do give each icon-only download button an `aria-label` and a matching `title`.
- Don't crop, rotate or edit a photo. The viewer only shows and saves it.

## Source

- `parts/blocks_d.html` `ln.hasPhotos` (lines 146 to 162): the thumbnails, labels and download buttons.
- `parts/M.html` proof photos (lines 355 to 362): the `photos` list with `label`, `viewLabel`, `saveLabel` and `src`.
- `parts/M.html` viewer state (lines 426 to 445) and viewer markup (lines 59 to 83).
