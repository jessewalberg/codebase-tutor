/**
 * Tag capture queries, one S-expression string per supported grammar.
 *
 * `@vscode/tree-sitter-wasm` ships the compiled grammars but NOT the upstream
 * `tags.scm` query files, so we carry our own minimal set here. They are kept
 * deliberately small — enough to surface the symbol surface the repo-map and
 * chunker need (function/class/method/interface DEFINITIONS and call
 * REFERENCES), not a full highlight grammar.
 *
 * Capture-name convention (the parser maps these onto {@link SymbolRef} + kind):
 *   - `@definition.function`  → a free function / arrow / function-expression binding
 *   - `@definition.class`     → a class / struct / enum
 *   - `@definition.method`    → a method on a class/object
 *   - `@definition.interface` → an interface / trait / protocol
 *   - `@definition.module`    → a module-like grouping (namespace, package)
 *   - `@reference.call`       → a call site identifier (the callee name)
 *
 * The captured node IS the identifier node, so its byte span is the name's span.
 * Kept as inline strings (not `.scm` assets) so `tsc` ships them with no extra
 * build step or runtime file resolution.
 */

/** The definition-capture name → coarse {@link SpanKind} mapping the parser uses. */
export const DEFINITION_KINDS: Readonly<Record<string, "function" | "class" | "method" | "interface" | "module">> = {
  "definition.function": "function",
  "definition.class": "class",
  "definition.method": "method",
  "definition.interface": "interface",
  "definition.module": "module",
};

const TYPESCRIPT = String.raw`
; --- definitions ---
(function_declaration
  name: (identifier) @definition.function)

(function_signature
  name: (identifier) @definition.function)

(generator_function_declaration
  name: (identifier) @definition.function)

(variable_declarator
  name: (identifier) @definition.function
  value: [(arrow_function) (function_expression)])

(class_declaration
  name: (type_identifier) @definition.class)

(abstract_class_declaration
  name: (type_identifier) @definition.class)

(enum_declaration
  name: (identifier) @definition.class)

(interface_declaration
  name: (type_identifier) @definition.interface)

(type_alias_declaration
  name: (type_identifier) @definition.interface)

(method_definition
  name: (property_identifier) @definition.method)

(method_signature
  name: (property_identifier) @definition.method)

(internal_module
  name: (identifier) @definition.module)

(module
  name: (identifier) @definition.module)

; --- references (call sites) ---
(call_expression
  function: (identifier) @reference.call)

(call_expression
  function: (member_expression
    property: (property_identifier) @reference.call))

(new_expression
  constructor: (identifier) @reference.call)
`;

const JAVASCRIPT = String.raw`
; --- definitions ---
(function_declaration
  name: (identifier) @definition.function)

(generator_function_declaration
  name: (identifier) @definition.function)

(variable_declarator
  name: (identifier) @definition.function
  value: [(arrow_function) (function_expression)])

(class_declaration
  name: (identifier) @definition.class)

(method_definition
  name: (property_identifier) @definition.method)

; --- references (call sites) ---
(call_expression
  function: (identifier) @reference.call)

(call_expression
  function: (member_expression
    property: (property_identifier) @reference.call))

(new_expression
  constructor: (identifier) @reference.call)
`;

const PYTHON = String.raw`
; --- definitions ---
(function_definition
  name: (identifier) @definition.function)

(class_definition
  name: (identifier) @definition.class)

; --- references (call sites) ---
(call
  function: (identifier) @reference.call)

(call
  function: (attribute
    attribute: (identifier) @reference.call))
`;

const GO = String.raw`
(function_declaration
  name: (identifier) @definition.function)

(method_declaration
  name: (field_identifier) @definition.method)

(type_declaration
  (type_spec
    name: (type_identifier) @definition.class))

(call_expression
  function: (identifier) @reference.call)

(call_expression
  function: (selector_expression
    field: (field_identifier) @reference.call))
`;

const RUST = String.raw`
(function_item
  name: (identifier) @definition.function)

(struct_item
  name: (type_identifier) @definition.class)

(enum_item
  name: (type_identifier) @definition.class)

(trait_item
  name: (type_identifier) @definition.interface)

(mod_item
  name: (identifier) @definition.module)

(call_expression
  function: (identifier) @reference.call)

(call_expression
  function: (field_expression
    field: (field_identifier) @reference.call))

(macro_invocation
  macro: (identifier) @reference.call)
`;

const JAVA = String.raw`
(method_declaration
  name: (identifier) @definition.method)

(class_declaration
  name: (identifier) @definition.class)

(enum_declaration
  name: (identifier) @definition.class)

(interface_declaration
  name: (identifier) @definition.interface)

(method_invocation
  name: (identifier) @reference.call)

(object_creation_expression
  type: (type_identifier) @reference.call)
`;

const RUBY = String.raw`
(method
  name: (identifier) @definition.method)

(singleton_method
  name: (identifier) @definition.method)

(class
  name: (constant) @definition.class)

(module
  name: (constant) @definition.module)

(call
  method: (identifier) @reference.call)
`;

/**
 * Grammar id → query string. TSX shares the TypeScript query (same node types
 * for the constructs we capture); JavaScript reuses the TypeScript query too
 * (the JS grammar is a strict subset for these node names).
 */
export const TAG_QUERIES: Readonly<Record<string, string>> = {
  typescript: TYPESCRIPT,
  tsx: TYPESCRIPT,
  javascript: JAVASCRIPT,
  python: PYTHON,
  go: GO,
  rust: RUST,
  java: JAVA,
  ruby: RUBY,
};
