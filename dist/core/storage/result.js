/**
 * A small success-or-error type.
 *
 * Reading a file that a human edited can fail in ordinary ways (broken YAML, a missing field).
 * Those are expected outcomes, not crashes, so parsing functions return a {@link Result} and
 * the caller decides what to do (for example: index the file as `status: invalid`, spec §10.3).
 */
/** Wraps a value as a successful {@link Result}. */
export function ok(value) {
    return { ok: true, value };
}
/** Wraps an error as a failed {@link Result}. */
export function err(error) {
    return { ok: false, error };
}
//# sourceMappingURL=result.js.map