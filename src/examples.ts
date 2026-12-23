export interface Example {
  id: string;
  name: string;
  /** Where to open it, as a share of the run: the first step of most programs has nothing to show. */
  at: number;
  code: string;
}

export const EXAMPLES: Example[] = [
  { id: "quicksort", at: 0.36, name: "Quicksort", code: `// Drag the timeline below, or use the arrow keys.
function quicksort(list, lo, hi) {
  if (lo >= hi) return;

  const pivot = list[hi];
  let i = lo;
  for (let j = lo; j < hi; j++) {
    if (list[j] < pivot) {
      [list[i], list[j]] = [list[j], list[i]];
      i++;
    }
  }
  [list[i], list[hi]] = [list[hi], list[i]];

  quicksort(list, lo, i - 1);
  quicksort(list, i + 1, hi);
}

const numbers = [7, 2, 9, 4, 3, 8, 6, 1, 5];
quicksort(numbers, 0, numbers.length - 1);
console.log(numbers);
` },
  { id: "reverse-list", at: 0.72, name: "Reverse a linked list", code: `class Node {
  constructor(value, next = null) {
    this.value = value;
    this.next = next;
  }
}

function reverse(head) {
  let previous = null;
  let current = head;
  while (current) {
    const next = current.next;
    current.next = previous;
    previous = current;
    current = next;
  }
  return previous;
}

let list = new Node("a", new Node("b", new Node("c", new Node("d"))));
list = reverse(list);
console.log(list.value);
` },
  { id: "tree", at: 0.5, name: "Binary search tree", code: `class Tree {
  constructor(value) {
    this.value = value;
    this.left = null;
    this.right = null;
  }

  insert(value) {
    const side = value < this.value ? "left" : "right";
    if (this[side]) this[side].insert(value);
    else this[side] = new Tree(value);
  }
}

function inOrder(tree, visit) {
  if (!tree) return;
  inOrder(tree.left, visit);
  visit(tree.value);
  inOrder(tree.right, visit);
}

const root = new Tree(5);
for (const value of [2, 8, 1, 4, 9]) root.insert(value);

const sorted = [];
inOrder(root, (value) => sorted.push(value));
console.log(sorted);
` },
  { id: "maze", at: 0.42, name: "Shortest path in a maze", code: `const maze = [
  [0, 0, 0, 1, 0],
  [1, 1, 0, 1, 0],
  [0, 0, 0, 0, 0],
  [0, 1, 1, 1, 0],
  [0, 0, 0, 1, 0],
];

// Breadth-first search: write each cell's distance from the start.
const distance = maze.map((row) => row.map(() => -1));
const queue = [[0, 0]];
distance[0][0] = 0;

while (queue.length) {
  const [r, c] = queue.shift();
  for (const [dr, dc] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
    const y = r + dr;
    const x = c + dc;
    if (maze[y]?.[x] !== 0 || distance[y][x] !== -1) continue;
    distance[y][x] = distance[r][c] + 1;
    queue.push([y, x]);
  }
}
console.log("Steps to the far corner:", distance[4][4]);
` },
  { id: "closures", at: 0.75, name: "How closures remember", code: `function makeCounter(name) {
  let count = 0;
  return () => {
    count++;
    return name + ": " + count;
  };
}

// Each counter keeps its own count alive.
const apples = makeCounter("apples");
const pears = makeCounter("pears");

apples();
apples();
console.log(apples());
console.log(pears());
` },
  { id: "memo", at: 0.5, name: "Fibonacci with a memo", code: `const memo = new Map();

function fib(n) {
  if (n < 2) return n;
  if (memo.has(n)) return memo.get(n);
  const result = fib(n - 1) + fib(n - 2);
  memo.set(n, result);
  return result;
}

console.log(fib(9));
` },
  { id: "queens", at: 0.6, name: "Six queens", code: `const size = 6;
const board = Array.from({ length: size }, () => Array(size).fill("."));

function safe(row, col) {
  for (let r = 0; r < row; r++) {
    const c = board[r].indexOf("Q");
    if (c === col || Math.abs(c - col) === row - r) return false;
  }
  return true;
}

function place(row) {
  if (row === size) return true;
  for (let col = 0; col < size; col++) {
    if (!safe(row, col)) continue;
    board[row][col] = "Q";
    if (place(row + 1)) return true;
    board[row][col] = ".";
  }
  return false;
}

place(0);
for (const row of board) console.log(row.join(" "));
` },
  { id: "bug", at: 0.55, name: "Find the bug", code: `// This should remove every even number, but one survives.
// Go to the end, click the leftover 4, then press
// "Previous change" to see how it slipped past i.
const numbers = [1, 2, 4, 5, 6, 7];

for (let i = 0; i < numbers.length; i++) {
  if (numbers[i] % 2 === 0) {
    numbers.splice(i, 1);
  }
}

console.log(numbers);
` },
];
