import type { ModuleBrand } from "@amp/contracts/modules";

export function BrandMark({ brand, size = 28 }: { brand: ModuleBrand; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden border border-line ${brand.src ? `bg-white ${brand.raster ? "" : "dark:bg-white/95"}` : "bg-accent-soft text-accent"}`}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.27), fontSize: Math.round(size * 0.4) }}
    >
      {brand.src ? (
        <img src={brand.src} alt="" loading="lazy" decoding="async" className="object-contain" style={{ width: "64%", height: "64%" }} />
      ) : (
        brand.monogram
      )}
    </span>
  );
}
