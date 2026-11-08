# An image in a bordered tile fills the tile, never repeats its size

- Lesson: inside a fixed-size tile with a border, size the `next/image` (or `RemoteOrBlobImage`) with `h-full w-full`, never with the tile's own `h-10 w-10` or `h-[72px] w-[72px]`.
- Why: the 1px border makes the tile's inside 2px smaller, and Tailwind's `img { max-width: 100% }` then trims only the image's width, so Next logs "has either width or height modified, but not the other" on every page that draws the logo.
- Source: #5705 (BrandLogo and LogoCoverSection)
