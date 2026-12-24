/**
 * Lumigift SQL safety rules (issue #688, see docs/audit/sql-injection-audit.md).
 *
 * no-interpolated-sql
 *   Flags a `query` / `execute` call whose SQL text is built from a value that
 *   is not a compile-time constant:
 *     pool.query(`SELECT * FROM gifts WHERE id = ${id}`)   // flagged
 *     pool.query("SELECT * FROM gifts WHERE id = " + id)   // flagged
 *     const q = `SELECT ... ${where}`; pool.query(q)        // flagged
 *   Allowed: string literals, constant template strings, constant identifiers
 *   (const bound to a constant), and $1/$2 placeholders with a params array.
 *
 *   Limitation: query text passed in as a function parameter is not traced.
 */

const QUERY_METHODS = new Set(["query", "queryRaw", "execute", "executeRaw"]);
const MAX_DEPTH = 10;

function calledName(callee) {
  if (callee.type === "Identifier") return callee.name;
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    return callee.property.name;
  }
  return null;
}

function findVariable(scope, name) {
  for (let s = scope; s; s = s.upper) {
    const variable = s.set.get(name);
    if (variable) return variable;
  }
  return null;
}

/**
 * Classifies how an expression contributes to SQL text.
 * - "static":  known constant
 * - "dynamic": built from a non-constant value (flagged)
 * - "unknown": cannot be traced (not flagged)
 */
function evaluate(node, scope, depth = 0) {
  if (depth > MAX_DEPTH) return "unknown";

  switch (node.type) {
    case "Literal":
      return "static";

    case "TemplateLiteral":
      return node.expressions.every((expr) => evaluate(expr, scope, depth + 1) === "static")
        ? "static"
        : "dynamic";

    case "BinaryExpression":
      if (node.operator !== "+") return "unknown";
      return evaluate(node.left, scope, depth + 1) === "static" &&
        evaluate(node.right, scope, depth + 1) === "static"
        ? "static"
        : "dynamic";

    case "ConditionalExpression": {
      const branches = [
        evaluate(node.consequent, scope, depth + 1),
        evaluate(node.alternate, scope, depth + 1),
      ];
      if (branches.includes("dynamic")) return "dynamic";
      return branches.every((b) => b === "static") ? "static" : "unknown";
    }

    case "Identifier": {
      const variable = findVariable(scope, node.name);
      if (!variable || variable.defs.length !== 1) return "unknown";
      const def = variable.defs[0];
      if (def.type !== "Variable" || !def.node.init) return "unknown";
      // Reassigned after declaration: the value at the call site is not traceable.
      if (variable.references.some((ref) => ref.isWrite() && !ref.init)) return "dynamic";
      return evaluate(def.node.init, variable.scope, depth + 1);
    }

    default:
      return "unknown";
  }
}

const noInterpolatedSql = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow building SQL text from non-constant values at query call sites (use $1/$2 placeholders)",
    },
    schema: [],
    messages: {
      interpolated:
        "SQL text is built from a non-constant value. Use a constant string with $1/$2 placeholders and a params array (issue #688).",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    return {
      CallExpression(node) {
        if (node.arguments.length === 0) return;
        const name = calledName(node.callee);
        if (!name || !QUERY_METHODS.has(name)) return;

        const sqlArg = node.arguments[0];
        if (evaluate(sqlArg, sourceCode.getScope(node)) === "dynamic") {
          context.report({ node: sqlArg, messageId: "interpolated" });
        }
      },
    };
  },
};

export default {
  rules: {
    "no-interpolated-sql": noInterpolatedSql,
  },
};
