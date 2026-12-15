// Exact, case-sensitive model references and provider-qualified prefix patterns.
const MAX_PATTERNS = 128;
const MAX_PATTERN_LENGTH = 256;

export function isModelSwitchList(value: unknown): value is string[] {
	return Array.isArray(value) && value.length <= MAX_PATTERNS && [...value].every((pattern: unknown) => {
		if (typeof pattern !== "string" || pattern.length > MAX_PATTERN_LENGTH) return false;
		const wildcard = pattern.endsWith("*");
		const literal = wildcard ? pattern.slice(0, -1) : pattern;
		const slash = literal.indexOf("/");
		return slash > 0 && (wildcard || slash < literal.length - 1) && !/[\s\p{Cc}*?\[\]{}\\]/u.test(literal);
	});
}

export function allowsModelSwitch(patterns: readonly string[] | undefined, ref: string): boolean {
	return patterns === undefined || patterns.some((pattern) =>
		pattern.endsWith("*") ? ref.startsWith(pattern.slice(0, -1)) : ref === pattern,
	);
}

/** Mirrors the bridge's exact slash command token (not paths such as /model/config). */
export function webModelArgs(text: string): string | undefined {
	return /^\/model(?=\s|$)([\s\S]*)$/i.exec(text)?.[1]?.trim();
}
