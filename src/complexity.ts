import { isJsonObject, isStringArray, joinPointer, resolveLocalRef } from './json-pointer.js';
import type { ComplexityMetrics, JsonObject, RefCycle } from './types.js';

export const MAX_WALK_DEPTH = 512;
export const MAX_WALK_NODES = 50_000;
export const MAX_ESCAPE_STEPS = 4096;
const MAX_TOTAL_ESCAPE_STEPS = 32_768;
const PRIMITIVE_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null']);

export interface VisitedSchemaNode {
  readonly node: JsonObject;
  readonly pointer: string;
  readonly isRoot: boolean;
  readonly depth: number;
}

/**
 * Traverses the physical JSON Schema AST once per node, including `$defs` and
 * `definitions`, producing canonical RFC 6901 pointers.
 * Returns `true` if traversal hit `MAX_WALK_DEPTH` or `MAX_WALK_NODES`.
 */
export function walkSchemaNodes(
  schema: JsonObject,
  pointerPrefix = '',
  visitor: (visited: VisitedSchemaNode) => void,
): boolean {
  const activeObjects = new Set<JsonObject>();
  let visitedNodes = 0;
  let walkTruncated = false;

  function visit(
    node: JsonObject,
    pointer: string,
    depth: number,
    isRoot: boolean,
    recursionDepth: number,
  ): void {
    if (activeObjects.has(node)) {
      return;
    }
    if (recursionDepth >= MAX_WALK_DEPTH || visitedNodes >= MAX_WALK_NODES) {
      walkTruncated = true;
      return;
    }
    visitedNodes += 1;
    activeObjects.add(node);

    try {
      visitor({ node, pointer, isRoot, depth });
      const nextRecursion = recursionDepth + 1;

      if (isJsonObject(node.properties)) {
        for (const [key, propVal] of Object.entries(node.properties)) {
          if (isJsonObject(propVal)) {
            visit(propVal, joinPointer(pointer, 'properties', key), depth + 1, false, nextRecursion);
          }
        }
      }

      if (isJsonObject(node.patternProperties)) {
        for (const [key, propVal] of Object.entries(node.patternProperties)) {
          if (isJsonObject(propVal)) {
            visit(
              propVal,
              joinPointer(pointer, 'patternProperties', key),
              depth + 1,
              false,
              nextRecursion,
            );
          }
        }
      }

      if (isJsonObject(node.additionalProperties)) {
        visit(
          node.additionalProperties,
          joinPointer(pointer, 'additionalProperties'),
          depth + 1,
          false,
          nextRecursion,
        );
      }

      if (isJsonObject(node.unevaluatedProperties)) {
        visit(
          node.unevaluatedProperties,
          joinPointer(pointer, 'unevaluatedProperties'),
          depth + 1,
          false,
          nextRecursion,
        );
      }

      if (isJsonObject(node.items)) {
        visit(node.items, joinPointer(pointer, 'items'), depth + 1, false, nextRecursion);
      } else if (Array.isArray(node.items)) {
        node.items.forEach((item, index) => {
          if (isJsonObject(item)) {
            visit(item, joinPointer(pointer, 'items', index), depth + 1, false, nextRecursion);
          }
        });
      }

      if (Array.isArray(node.prefixItems)) {
        node.prefixItems.forEach((item, index) => {
          if (isJsonObject(item)) {
            visit(
              item,
              joinPointer(pointer, 'prefixItems', index),
              depth + 1,
              false,
              nextRecursion,
            );
          }
        });
      }

      if (isJsonObject(node.unevaluatedItems)) {
        visit(
          node.unevaluatedItems,
          joinPointer(pointer, 'unevaluatedItems'),
          depth + 1,
          false,
          nextRecursion,
        );
      }

      if (isJsonObject(node.contains)) {
        visit(node.contains, joinPointer(pointer, 'contains'), depth + 1, false, nextRecursion);
      }

      for (const combinator of ['anyOf', 'oneOf', 'allOf'] as const) {
        const branches = node[combinator];
        if (Array.isArray(branches)) {
          branches.forEach((branch, index) => {
            if (isJsonObject(branch)) {
              visit(branch, joinPointer(pointer, combinator, index), depth, false, nextRecursion);
            }
          });
        }
      }

      for (const conditional of ['if', 'then', 'else', 'not'] as const) {
        const branch = node[conditional];
        if (isJsonObject(branch)) {
          visit(branch, joinPointer(pointer, conditional), depth, false, nextRecursion);
        }
      }

      if (isJsonObject(node.dependentSchemas)) {
        for (const [depKey, depSchema] of Object.entries(node.dependentSchemas)) {
          if (isJsonObject(depSchema)) {
            visit(
              depSchema,
              joinPointer(pointer, 'dependentSchemas', depKey),
              depth,
              false,
              nextRecursion,
            );
          }
        }
      }

      for (const defsKey of ['$defs', 'definitions'] as const) {
        const defs = node[defsKey];
        if (isJsonObject(defs)) {
          for (const [defName, defVal] of Object.entries(defs)) {
            if (isJsonObject(defVal)) {
              visit(defVal, joinPointer(pointer, defsKey, defName), 0, false, nextRecursion);
            }
          }
        }
      }
    } finally {
      activeObjects.delete(node);
    }
  }

  const rootPointer = pointerPrefix === '' ? '/' : pointerPrefix;
  visit(schema, rootPointer, 0, true, 0);
  return walkTruncated;
}

interface RefStackFrame {
  readonly key: string;
  readonly edgeStartIndex: number;
}

interface PathEdge {
  readonly canTerminate: boolean;
  readonly viaRequired: boolean;
  readonly viaPositiveMinItems: boolean;
}

interface DfsResult {
  readonly maxRelDepth: number;
  readonly minAncestorIndex: number;
  readonly truncated: boolean;
}

interface EscapeBudget {
  remaining: number;
  exhausted: boolean;
}

function isImmediateNonRecursiveEscape(branch: JsonObject): boolean {
  if (typeof branch.$ref === 'string') {
    return false;
  }
  if (branch.type === 'null') {
    return true;
  }
  if (Array.isArray(branch.type) && branch.type.includes('null')) {
    return true;
  }
  if (Object.hasOwn(branch, 'const')) {
    return true;
  }
  if (Array.isArray(branch.enum) && branch.enum.length > 0) {
    return true;
  }
  return typeof branch.type === 'string' && PRIMITIVE_TYPES.has(branch.type);
}

function isDefinitelyNonRecursiveEscape(
  branch: JsonObject,
  activeKeys: ReadonlySet<string>,
  root: JsonObject,
  visitedKeys = new Set<string>(),
  budget: EscapeBudget = { remaining: MAX_ESCAPE_STEPS, exhausted: false },
  callDepth = 0,
): boolean {
  if (budget.remaining <= 0 || callDepth >= MAX_WALK_DEPTH) {
    budget.exhausted = true;
    return false;
  }
  budget.remaining -= 1;

  if (typeof branch.$ref === 'string') {
    const resolved = resolveLocalRef(root, branch.$ref);
    if (!resolved) {
      return true;
    }
    const key = resolved.pointer;
    if (activeKeys.has(key) || visitedKeys.has(key)) {
      return false;
    }
    const nextVisited = new Set(visitedKeys);
    nextVisited.add(key);
    return isDefinitelyNonRecursiveEscape(
      resolved.target,
      activeKeys,
      root,
      nextVisited,
      budget,
      callDepth + 1,
    );
  }

  if (isImmediateNonRecursiveEscape(branch)) {
    return true;
  }

  if (
    branch.type === 'array' ||
    isJsonObject(branch.items) ||
    Array.isArray(branch.items) ||
    Array.isArray(branch.prefixItems)
  ) {
    const minItems = typeof branch.minItems === 'number' ? branch.minItems : 0;
    if (minItems <= 0) {
      return true;
    }
    if (isJsonObject(branch.items)) {
      return isDefinitelyNonRecursiveEscape(
        branch.items,
        activeKeys,
        root,
        visitedKeys,
        budget,
        callDepth + 1,
      );
    }
    if (Array.isArray(branch.items)) {
      return branch.items.every((item, idx) =>
        idx >= minItems || !isJsonObject(item)
          ? true
          : isDefinitelyNonRecursiveEscape(
              item,
              activeKeys,
              root,
              visitedKeys,
              budget,
              callDepth + 1,
            ),
      );
    }
    if (Array.isArray(branch.prefixItems)) {
      return branch.prefixItems.every((item, idx) =>
        idx >= minItems || !isJsonObject(item)
          ? true
          : isDefinitelyNonRecursiveEscape(
              item,
              activeKeys,
              root,
              visitedKeys,
              budget,
              callDepth + 1,
            ),
      );
    }
    return true;
  }

  if (branch.type === 'object' || isJsonObject(branch.properties)) {
    const required = isStringArray(branch.required) ? branch.required : [];
    if (required.length === 0) {
      return true;
    }
    if (!isJsonObject(branch.properties)) {
      return true;
    }
    const props = branch.properties;
    return required.every((reqKey) => {
      const prop = Object.hasOwn(props, reqKey) ? props[reqKey] : undefined;
      if (!isJsonObject(prop)) {
        return true;
      }
      return isDefinitelyNonRecursiveEscape(
        prop,
        activeKeys,
        root,
        visitedKeys,
        budget,
        callDepth + 1,
      );
    });
  }

  if (Array.isArray(branch.anyOf)) {
    return branch.anyOf.some(
      (sub) =>
        isJsonObject(sub) &&
        isDefinitelyNonRecursiveEscape(sub, activeKeys, root, visitedKeys, budget, callDepth + 1),
    );
  }

  if (Array.isArray(branch.oneOf)) {
    return branch.oneOf.some(
      (sub) =>
        isJsonObject(sub) &&
        isDefinitelyNonRecursiveEscape(sub, activeKeys, root, visitedKeys, budget, callDepth + 1),
    );
  }

  if (Array.isArray(branch.allOf) && branch.allOf.length > 0) {
    return branch.allOf.every(
      (sub) =>
        !isJsonObject(sub) ||
        isDefinitelyNonRecursiveEscape(sub, activeKeys, root, visitedKeys, budget, callDepth + 1),
    );
  }

  return false;
}

export function isObjectSchemaNode(node: JsonObject): boolean {
  if (node.type === 'object') {
    return true;
  }
  if (Array.isArray(node.type) && node.type.includes('object')) {
    return true;
  }
  return isJsonObject(node.properties);
}

/**
 * Computes deterministic grammar complexity metrics, logical nesting depth,
 * and `$ref` cycle boundedness for a JSON Schema.
 */
export function analyzeSchemaComplexity(
  root: JsonObject,
  pointerPrefix = '',
): ComplexityMetrics {
  let maxDepth = 0;
  let objectCount = 0;
  let propertyCount = 0;
  let totalPropertyNameChars = 0;
  let totalStringChars = 0;
  let optionalPropertyCount = 0;
  let unionCount = 0;
  let enumValueCount = 0;
  let maxEnumSize = 0;
  let arrayBoundDuplication = 0;
  let numericBoundCount = 0;
  let refCount = 0;

  // Physical node stats are counted once per physical node to stay deterministic
  // even when a `$defs` entry is referenced multiple times.
  const walkTruncated = walkSchemaNodes(root, pointerPrefix, ({ node }) => {
    if (isObjectSchemaNode(node)) {
      objectCount += 1;
      if (isJsonObject(node.properties)) {
        const keys = Object.keys(node.properties);
        propertyCount += keys.length;
        for (const key of keys) {
          totalPropertyNameChars += key.length;
          totalStringChars += key.length;
        }
        const requiredSet = new Set(isStringArray(node.required) ? node.required : []);
        for (const key of keys) {
          if (!requiredSet.has(key)) {
            optionalPropertyCount += 1;
          }
        }
      }
    }

    for (const defsKey of ['$defs', 'definitions'] as const) {
      const defs = node[defsKey];
      if (isJsonObject(defs)) {
        for (const defName of Object.keys(defs)) {
          totalStringChars += defName.length;
        }
      }
    }

    if (Array.isArray(node.anyOf)) {
      unionCount += node.anyOf.length;
    }
    if (Array.isArray(node.oneOf)) {
      unionCount += node.oneOf.length;
    }

    if (Array.isArray(node.enum)) {
      enumValueCount += node.enum.length;
      if (node.enum.length > maxEnumSize) {
        maxEnumSize = node.enum.length;
      }
      for (const val of node.enum) {
        if (typeof val === 'string') {
          totalStringChars += val.length;
        }
      }
    }

    if (typeof node.const === 'string') {
      totalStringChars += node.const.length;
    }

    const minItems = typeof node.minItems === 'number' ? node.minItems : undefined;
    const maxItems = typeof node.maxItems === 'number' ? node.maxItems : undefined;
    if (minItems !== undefined && minItems > 0) {
      arrayBoundDuplication += minItems;
    }
    if (maxItems !== undefined && maxItems > 0) {
      arrayBoundDuplication += maxItems;
    }

    if (
      typeof node.minimum === 'number' ||
      typeof node.maximum === 'number' ||
      typeof node.exclusiveMinimum === 'number' ||
      typeof node.exclusiveMaximum === 'number' ||
      typeof node.multipleOf === 'number'
    ) {
      numericBoundCount += 1;
    }

    if (typeof node.$ref === 'string') {
      refCount += 1;
    }
  });

  // Logical DFS graph walk for true nesting depth and cycle boundedness.
  const cycles: RefCycle[] = [];
  const seenCycleKeys = new Set<string>();
  const visitedDefKeys = new Set<string>();
  const memoSubtreeRelDepth = new Map<string, number>();

  const refStack: RefStackFrame[] = [{ key: '/', edgeStartIndex: 0 }];
  const edgeStack: PathEdge[] = [];

  function activeKeySet(): Set<string> {
    return new Set(refStack.map((frame) => frame.key));
  }

  function recordCycle(ref: string, canonicalKey: string, pointer: string, frameIndex: number): void {
    const startEdge = refStack[frameIndex]?.edgeStartIndex ?? 0;
    const cycleEdges = edgeStack.slice(startEdge);

    const bounded = cycleEdges.some((edge) => edge.canTerminate);
    const viaRequired = cycleEdges.some((edge) => edge.viaRequired);
    const viaPositiveMinItems = cycleEdges.some((edge) => edge.viaPositiveMinItems);

    const dedupeKey = `${canonicalKey}::${bounded ? 'bounded' : 'unbounded'}::${pointer}`;
    if (!seenCycleKeys.has(dedupeKey)) {
      seenCycleKeys.add(dedupeKey);
      cycles.push({
        pointer,
        targetRef: ref,
        bounded,
        viaRequired,
        viaPositiveMinItems,
      });
    }
  }

  const MAX_LOGICAL_DEPTH = 64;
  const MAX_DFS_VISITS = 20_000;
  let dfsVisits = 0;
  let totalEscapeRemaining = MAX_TOTAL_ESCAPE_STEPS;
  let hitMaxDepth = false;
  let hitMaxVisits = false;

  function dfs(node: JsonObject, pointer: string, depth: number, callDepth = 0): DfsResult {
    dfsVisits += 1;
    if (dfsVisits > MAX_DFS_VISITS) {
      hitMaxVisits = true;
      return { maxRelDepth: 0, minAncestorIndex: Number.POSITIVE_INFINITY, truncated: true };
    }
    if (depth > maxDepth) {
      maxDepth = depth;
    }
    if (depth >= MAX_LOGICAL_DEPTH || callDepth >= MAX_WALK_DEPTH) {
      hitMaxDepth = true;
      return { maxRelDepth: 0, minAncestorIndex: Number.POSITIVE_INFINITY, truncated: true };
    }
    const nextCallDepth = callDepth + 1;

    let localMaxRel = 0;
    let minAncestorIndex = Number.POSITIVE_INFINITY;
    let truncated = false;

    const mergeChild = (child: DfsResult, stepDepth: number): void => {
      if (child.maxRelDepth + stepDepth > localMaxRel) {
        localMaxRel = child.maxRelDepth + stepDepth;
      }
      if (child.minAncestorIndex < minAncestorIndex) {
        minAncestorIndex = child.minAncestorIndex;
      }
      if (child.truncated) {
        truncated = true;
      }
    };

    if (typeof node.$ref === 'string') {
      const ref = node.$ref;
      const resolved = resolveLocalRef(root, ref);
      if (resolved) {
        const key = resolved.pointer;
        const existingIndex = refStack.findIndex((frame) => frame.key === key);
        if (existingIndex !== -1) {
          recordCycle(ref, key, pointer, existingIndex);
          return { maxRelDepth: 0, minAncestorIndex: existingIndex, truncated: false };
        }

        const cachedRelDepth = memoSubtreeRelDepth.get(key);
        if (cachedRelDepth !== undefined) {
          if (depth + cachedRelDepth >= MAX_LOGICAL_DEPTH) {
            hitMaxDepth = true;
            truncated = true;
          }
          const reachedDepth = Math.min(MAX_LOGICAL_DEPTH, depth + cachedRelDepth);
          if (reachedDepth > maxDepth) {
            maxDepth = reachedDepth;
          }
          if (cachedRelDepth > localMaxRel) {
            localMaxRel = cachedRelDepth;
          }
        } else {
          visitedDefKeys.add(key);
          const frameIndex = refStack.length;
          refStack.push({ key, edgeStartIndex: edgeStack.length });
          const resolvedFullPointer =
            resolved.pointer === '/'
              ? pointerPrefix === ''
                ? '/'
                : pointerPrefix
              : `${pointerPrefix === '/' ? '' : pointerPrefix}${resolved.pointer}`;
          const child = dfs(resolved.target, resolvedFullPointer, depth, nextCallDepth);
          refStack.pop();
          mergeChild(child, 0);

          if (!child.truncated && child.minAncestorIndex >= frameIndex) {
            memoSubtreeRelDepth.set(key, child.maxRelDepth);
          }
        }
      }
      // Still inspect sibling keywords if present (unusual but legal in Draft 2020-12)
    }

    const nodeAllowsNull =
      node.type === 'null' || (Array.isArray(node.type) && node.type.includes('null'));

    if (isJsonObject(node.properties)) {
      const requiredSet = new Set(isStringArray(node.required) ? node.required : []);
      for (const [key, propVal] of Object.entries(node.properties)) {
        if (!isJsonObject(propVal)) {
          continue;
        }
        const isRequired = requiredSet.has(key);
        const propAllowsNull =
          propVal.type === 'null' ||
          (Array.isArray(propVal.type) && propVal.type.includes('null'));
        const canTerminate = !isRequired || nodeAllowsNull || propAllowsNull;

        edgeStack.push({
          canTerminate,
          viaRequired: isRequired,
          viaPositiveMinItems: false,
        });
        mergeChild(
          dfs(propVal, joinPointer(pointer, 'properties', key), depth + 1, nextCallDepth),
          1,
        );
        edgeStack.pop();
      }
    }

    if (isJsonObject(node.additionalProperties)) {
      const minProps = typeof node.minProperties === 'number' ? node.minProperties : 0;
      edgeStack.push({
        canTerminate: minProps <= 0 || nodeAllowsNull,
        viaRequired: false,
        viaPositiveMinItems: false,
      });
      mergeChild(
        dfs(
          node.additionalProperties,
          joinPointer(pointer, 'additionalProperties'),
          depth + 1,
          nextCallDepth,
        ),
        1,
      );
      edgeStack.pop();
    }

    if (isJsonObject(node.items)) {
      const minItems = typeof node.minItems === 'number' ? node.minItems : 0;
      const itemAllowsNull =
        node.items.type === 'null' ||
        (Array.isArray(node.items.type) && node.items.type.includes('null'));
      edgeStack.push({
        canTerminate: minItems <= 0 || nodeAllowsNull || itemAllowsNull,
        viaRequired: false,
        viaPositiveMinItems: minItems > 0,
      });
      mergeChild(dfs(node.items, joinPointer(pointer, 'items'), depth + 1, nextCallDepth), 1);
      edgeStack.pop();
    } else if (Array.isArray(node.items)) {
      const minItems = typeof node.minItems === 'number' ? node.minItems : 0;
      node.items.forEach((item, index) => {
        if (!isJsonObject(item)) {
          return;
        }
        const mandatoryTupleSlot = minItems > index;
        const itemAllowsNull =
          item.type === 'null' || (Array.isArray(item.type) && item.type.includes('null'));
        edgeStack.push({
          canTerminate: !mandatoryTupleSlot || nodeAllowsNull || itemAllowsNull,
          viaRequired: false,
          viaPositiveMinItems: mandatoryTupleSlot,
        });
        mergeChild(dfs(item, joinPointer(pointer, 'items', index), depth + 1, nextCallDepth), 1);
        edgeStack.pop();
      });
    }

    if (Array.isArray(node.prefixItems)) {
      const minItems = typeof node.minItems === 'number' ? node.minItems : 0;
      node.prefixItems.forEach((item, index) => {
        if (!isJsonObject(item)) {
          return;
        }
        const mandatoryTupleSlot = minItems > index;
        const itemAllowsNull =
          item.type === 'null' || (Array.isArray(item.type) && item.type.includes('null'));
        edgeStack.push({
          canTerminate: !mandatoryTupleSlot || nodeAllowsNull || itemAllowsNull,
          viaRequired: false,
          viaPositiveMinItems: mandatoryTupleSlot,
        });
        mergeChild(
          dfs(item, joinPointer(pointer, 'prefixItems', index), depth + 1, nextCallDepth),
          1,
        );
        edgeStack.pop();
      });
    }

    for (const combinator of ['anyOf', 'oneOf'] as const) {
      const branches = node[combinator];
      if (!Array.isArray(branches)) {
        continue;
      }
      // Check direct non-recursive escapes first (e.g. { "type": "null" }) so a complex
      // earlier sibling can never starve a trivial escape branch regardless of array order.
      let hasEscapeBranch = branches.some(
        (sibling) => isJsonObject(sibling) && isImmediateNonRecursiveEscape(sibling),
      );
      if (!hasEscapeBranch) {
        const active = activeKeySet();
        let anyEscapeExhausted = false;
        for (const sibling of branches) {
          if (!isJsonObject(sibling)) {
            continue;
          }
          if (totalEscapeRemaining === 0) {
            anyEscapeExhausted = true;
            break;
          }
          const startRemaining = Math.min(MAX_ESCAPE_STEPS, totalEscapeRemaining);
          const escapeBudget: EscapeBudget = {
            remaining: startRemaining,
            exhausted: false,
          };
          const escaped = isDefinitelyNonRecursiveEscape(
            sibling,
            active,
            root,
            new Set<string>(),
            escapeBudget,
            0,
          );
          totalEscapeRemaining -= startRemaining - escapeBudget.remaining;
          if (escapeBudget.exhausted) {
            anyEscapeExhausted = true;
          }
          if (escaped) {
            hasEscapeBranch = true;
            break;
          }
        }
        if (!hasEscapeBranch && anyEscapeExhausted) {
          hitMaxVisits = true;
          truncated = true;
        }
      }
      branches.forEach((branch, index) => {
        if (!isJsonObject(branch)) {
          return;
        }
        edgeStack.push({
          canTerminate: hasEscapeBranch || nodeAllowsNull,
          viaRequired: false,
          viaPositiveMinItems: false,
        });
        mergeChild(dfs(branch, joinPointer(pointer, combinator, index), depth, nextCallDepth), 0);
        edgeStack.pop();
      });
    }

    if (Array.isArray(node.allOf)) {
      node.allOf.forEach((branch, index) => {
        if (!isJsonObject(branch)) {
          return;
        }
        edgeStack.push({
          canTerminate: nodeAllowsNull,
          viaRequired: false,
          viaPositiveMinItems: false,
        });
        mergeChild(dfs(branch, joinPointer(pointer, 'allOf', index), depth, nextCallDepth), 0);
        edgeStack.pop();
      });
    }

    for (const conditional of ['if', 'then', 'else'] as const) {
      const branch = node[conditional];
      if (isJsonObject(branch)) {
        edgeStack.push({
          canTerminate: true,
          viaRequired: false,
          viaPositiveMinItems: false,
        });
        mergeChild(dfs(branch, joinPointer(pointer, conditional), depth, nextCallDepth), 0);
        edgeStack.pop();
      }
    }

    if (isJsonObject(node.dependentSchemas)) {
      for (const [depKey, depSchema] of Object.entries(node.dependentSchemas)) {
        if (!isJsonObject(depSchema)) {
          continue;
        }
        edgeStack.push({
          canTerminate: true,
          viaRequired: false,
          viaPositiveMinItems: false,
        });
        mergeChild(
          dfs(depSchema, joinPointer(pointer, 'dependentSchemas', depKey), depth, nextCallDepth),
          0,
        );
        edgeStack.pop();
      }
    }

    return { maxRelDepth: localMaxRel, minAncestorIndex, truncated };
  }

  const rootPointer = pointerPrefix === '' ? '/' : pointerPrefix;
  const rootDfsResult = dfs(root, rootPointer, 0);
  let analysisTruncated = rootDfsResult.truncated || hitMaxDepth || hitMaxVisits;
  refStack.length = 0;

  // Also check any unreferenced `$defs` / `definitions` entries for cycles.
  for (const defsKey of ['$defs', 'definitions'] as const) {
    const defs = root[defsKey];
    if (!isJsonObject(defs)) {
      continue;
    }
    for (const [defName, defVal] of Object.entries(defs)) {
      if (!isJsonObject(defVal)) {
        continue;
      }
      const canonicalDefKey = joinPointer('', defsKey, defName);
      if (visitedDefKeys.has(canonicalDefKey)) {
        continue;
      }
      visitedDefKeys.add(canonicalDefKey);
      refStack.push({ key: canonicalDefKey, edgeStartIndex: edgeStack.length });
      const defDfsResult = dfs(defVal, joinPointer(pointerPrefix, defsKey, defName), 0);
      if (defDfsResult.truncated) {
        analysisTruncated = true;
      }
      refStack.pop();
    }
  }

  const truncated = analysisTruncated || hitMaxDepth || hitMaxVisits || walkTruncated;

  const branchingFactor =
    1 +
    unionCount +
    optionalPropertyCount +
    Math.ceil(enumValueCount / 5) +
    cycles.length * 3;

  const complexityScore =
    objectCount * 2 +
    propertyCount +
    Math.ceil(totalPropertyNameChars / 20) +
    optionalPropertyCount * 4 +
    unionCount * 6 +
    enumValueCount * 2 +
    arrayBoundDuplication * 5 +
    numericBoundCount * 2 +
    maxDepth * 5 +
    cycles.length * 10;

  return {
    maxDepth,
    objectCount,
    propertyCount,
    totalPropertyNameChars,
    totalStringChars,
    optionalPropertyCount,
    unionCount,
    enumValueCount,
    maxEnumSize,
    arrayBoundDuplication,
    numericBoundCount,
    refCount,
    cycles,
    branchingFactor,
    complexityScore,
    truncated,
  };
}
