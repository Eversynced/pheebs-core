// Same-row test gate: a test, then only `&&` links, then a write action. A producer records the
// sequence; this is a reader's rule, so it lives with the readers.
export const GATED_SHIP_SEQUENCE = /test_run( && [a-z_]+)* && (commit|push|pr_create)/;
