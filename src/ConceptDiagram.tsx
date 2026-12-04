import { useMemo } from 'react';
import type { Concept, Neighborhood } from './knowledge-api';

const nodeWidth = 150, nodeHeight = 54, gapX = 44, gapY = 18, pad = 12;

function layout(area: Neighborhood) {
  const byName = new Map(area.concepts.map(c => [c.name.toLowerCase(), c]));
  const rows = new Map<number, number>();
  const levels = new Map<string, number>();
  const edges = area.edges.filter(edge => byName.has(edge.from.toLowerCase()) && byName.has(edge.to.toLowerCase()));
  const parents = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.relation !== 'prerequisite' && edge.relation !== 'part-of') continue;
    const child = edge.to.toLowerCase();
    const list = parents.get(child) ?? [];
    list.push(edge.from.toLowerCase()); parents.set(child, list);
  }
  function level(name: string, visiting: Set<string>): number {
    const existing = levels.get(name);
    if (existing !== undefined) return existing;
    if (visiting.has(name)) return 0;
    visiting.add(name);
    let depth = 0;
    for (const parent of parents.get(name) ?? []) depth = Math.max(depth, level(parent, visiting) + 1);
    visiting.delete(name);
    levels.set(name, Math.min(depth, 5));
    return levels.get(name)!;
  }
  const nodes = area.concepts.map(concept => {
    const key = concept.name.toLowerCase(), col = level(key, new Set());
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    return { concept, x: pad + col * (nodeWidth + gapX), y: pad + row * (nodeHeight + gapY) };
  });
  const positions = new Map(nodes.map(node => [node.concept.name.toLowerCase(), node]));
  const lines = edges.map(edge => {
    const a = positions.get(edge.from.toLowerCase())!, b = positions.get(edge.to.toLowerCase())!;
    const forward = a.x <= b.x;
    const x1 = a.x + (forward ? nodeWidth : 0), x2 = b.x + (!forward || a.x === b.x ? nodeWidth : 0);
    const y1 = a.y + nodeHeight / 2, y2 = b.y + nodeHeight / 2;
    const mid = a.x === b.x ? x1 + gapX * 0.7 : (x1 + x2) / 2;
    return { edge, d: `M${x1} ${y1} C${mid} ${y1},${mid} ${y2},${x2} ${y2}` };
  });
  return { nodes, lines, width: Math.max(...nodes.map(n => n.x),0) + nodeWidth + gapX,
    height: Math.max(...nodes.map(n => n.y),0) + nodeHeight + pad };
}

export function ConceptDiagram({ area, describe, onFocus }: {
  area: Neighborhood; describe: (c: Concept) => string; onFocus: (name: string) => void;
}) {
  const graph = useMemo(() => layout(area), [area]);
  return <div className="concept-canvas" role="group" aria-label="Project concept diagram">
    <div style={{position:'relative', width:graph.width, height:graph.height}}>
      <svg width={graph.width} height={graph.height} aria-hidden="true">{graph.lines.map(({edge,d}) =>
        <path key={JSON.stringify([edge.from,edge.to,edge.relation])} d={d} fill="none" stroke="currentColor" strokeDasharray={edge.suggested ? '4 4' : undefined} />)}</svg>
      {graph.nodes.map(({concept,x,y}) => <button key={concept.name} className="study-map-node concept-diagram-node"
        style={{left:x,top:y,width:nodeWidth,height:nodeHeight}} onClick={() => onFocus(concept.name)}>
        <strong title={concept.name}>{concept.name}</strong><small>{describe(concept)}</small></button>)}
    </div>
  </div>;
}
