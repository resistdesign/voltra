/** Map a finite tree in postorder without relying on the JavaScript stack. */
export const mapTree = <Node, Result>(
  root: Node,
  children: (node: Node) => readonly Node[],
  map: (node: Node, results: Result[]) => Result,
): Result => {
  const frame = (node: Node) => ({
    node,
    children: children(node),
    results: [] as Result[],
  });
  const stack = [frame(root)];
  while (true) {
    const current = stack[stack.length - 1];
    if (current.results.length < current.children.length) {
      stack.push(frame(current.children[current.results.length]));
    } else {
      const result = map(current.node, current.results);
      stack.pop();
      if (!stack.length) return result;
      stack[stack.length - 1].results.push(result);
    }
  }
};
