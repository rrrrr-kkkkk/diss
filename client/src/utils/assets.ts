const files = import.meta.glob('../assets/{icons,brand,illustrations}/*', {
  eager: true, query: '?url', import: 'default',
}) as Record<string, string>

export function asset(folder: 'icons' | 'brand' | 'illustrations', filename: string) {
  return files[`../assets/${folder}/${filename}`]
}
