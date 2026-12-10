export function projectCachePath(projectId: string, file: "project" | "versions"): string {
  const bytes = (new TextEncoder).encode(projectId);
  const id = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");

  return `modrinth/projects/${id}/${file}.json`;
}
