/** The API writes UTC times with no zone marker, after a "T" or a space. */
export function serverDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const unmarked = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}[\d:.]*)$/.exec(value);
  return new Date(unmarked ? `${unmarked[1]}T${unmarked[2]}Z` : value);
}
