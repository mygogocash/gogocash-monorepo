/**
 * Stacked-card titles that never repeat within one list (#5707 S12). The kit
 * DataTable's `stacked.title` must tell a record from every other row: it
 * names the card's heading, its "Actions for" group and its More details. A
 * row whose plain title another row in `rows` shares gets `, <suffix>` added
 * ("Zalora, entry 3 in the file"); a title no other row has stays as it is.
 */
export function distinctTitles<Row>(
  rows: readonly Row[],
  plain: (row: Row) => string,
  suffix: (row: Row) => string,
): (row: Row) => string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const title = plain(row);
    counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  return (row) => {
    const title = plain(row);
    return (counts.get(title) ?? 0) > 1 ? `${title}, ${suffix(row)}` : title;
  };
}
