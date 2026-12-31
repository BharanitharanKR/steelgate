const NAMESPACE_SEPARATOR = '__';
const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * Qualify an upstream tool name with its server slug to prevent cross-server collisions.
 */
export function prefixToolName(upstreamSlug: string, toolName: string): string {
  if (!SLUG_PATTERN.test(upstreamSlug)) {
    throw new Error(`Invalid upstream slug "${upstreamSlug}". Must match ${SLUG_PATTERN.source}`);
  }
  if (!toolName.trim()) {
    throw new Error('Tool name cannot be empty');
  }
  return `${upstreamSlug}${NAMESPACE_SEPARATOR}${toolName}`;
}

/**
 * Split a qualified tool name back into its upstream slug and original tool name.
 */
export function parsePrefixedToolName(qualifiedName: string): {
  upstreamSlug: string;
  toolName: string;
} {
  const sepIndex = qualifiedName.indexOf(NAMESPACE_SEPARATOR);
  if (sepIndex <= 0 || sepIndex + NAMESPACE_SEPARATOR.length >= qualifiedName.length) {
    throw new Error(`Invalid qualified tool name "${qualifiedName}". Expected "<slug>__<tool>".`);
  }
  const upstreamSlug = qualifiedName.slice(0, sepIndex);
  const toolName = qualifiedName.slice(sepIndex + NAMESPACE_SEPARATOR.length);
  if (!SLUG_PATTERN.test(upstreamSlug)) {
    throw new Error(`Invalid upstream slug in qualified name "${qualifiedName}".`);
  }
  return { upstreamSlug, toolName };
}
