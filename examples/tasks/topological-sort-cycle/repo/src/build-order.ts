/** Maps a package to the packages it needs. */
export type Graph = Record<string, string[]>;

/** Lists packages so that each one comes after everything it needs. Ties are broken by name. */
export function buildOrder(graph: Graph): string[] {
  const done = new Set<string>();
  const order: string[] = [];

  function visit(name: string): void {
    if (done.has(name)) return;
    done.add(name);
    for (const dependency of (graph[name] ?? []).toSorted()) visit(dependency);
    order.push(name);
  }

  for (const name of Object.keys(graph).toSorted()) visit(name);
  return order;
}
