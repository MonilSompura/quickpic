/**
 * Photo filters, applied as CSS classes to the preview and the captured photo.
 *
 * "None" rather than "Original": the crop control alongside this one has an
 * "Original" option meaning the uncropped frame, and two buttons with the same label
 * doing unrelated things on the same screen is ambiguous to read and ambiguous to
 * an assistive technology announcing them.
 */
export const FILTER_PRESETS = [
  { id: 'normal', name: 'None', class: 'filter-normal' },
  { id: 'warm', name: 'Warm', class: 'filter-warm' },
  { id: 'vintage', name: 'Vintage', class: 'filter-vintage' },
  { id: 'mono', name: 'B&W', class: 'filter-mono' },
];

/** The CSS class for a filter id, falling back to the first preset. */
export function filterClassFor(id) {
  return (FILTER_PRESETS.find(f => f.id === id) || FILTER_PRESETS[0]).class;
}
