/**
 * The picture library, read when the first picture comes: with its native part it holds thirty megabytes. It keeps no
 * finished operations, since each picture is made once and then cached on disk.
 */
export async function pictures() {
  const { default: sharp } = await import("sharp");
  sharp.cache(false);
  return sharp;
}
