// Team helpers shared by the team, invites, projects and settings views: labels built from the
// role, owner and project fields of the API. They only build strings, so they also run in Node for
// tests.
import { plural } from "./ui/dom.js";

// A project the signed-in user works in as a member of its owner's team. Projects listed before
// teams existed carry no role and are the user's own.
export function isMemberProject(project) {
  return project?.role === "member";
}

// The projects the signed-in user owns, which are the ones they can invite people into.
export function ownedProjects(projects) {
  return (Array.isArray(projects) ? projects : []).filter((p) => p && !isMemberProject(p));
}

// "Owner", or "Member, owned by Dan" for a project shared with the user.
export function roleLabel(project) {
  if (!isMemberProject(project)) return "Owner";
  const owner = String(project.owner?.name ?? "").trim();
  return owner ? `Member, owned by ${owner}` : "Member";
}

// A person as a list shows them: their name, or their email when they have no name.
export function personLabel(person) {
  return String(person?.name ?? "").trim() || String(person?.email ?? "").trim() || "Someone";
}

// "app-mobile, web" from [{ slug, name }], by name; "No projects" for none.
export function projectNames(projects) {
  const names = (Array.isArray(projects) ? projects : []).map((p) => String(p?.name || p?.slug || "").trim()).filter(Boolean);
  return names.length ? names.join(", ") : "No projects";
}

// The link the owner sends an invited person: the API's `url`, or the same address made from the
// invite's ID when an older server leaves it out.
export function inviteLink(invite, origin = globalThis.location?.origin || "") {
  const url = String(invite?.url ?? "").trim();
  if (url) return url;
  return invite?.id ? `${origin}/#/invites/${encodeURIComponent(invite.id)}` : "";
}

// "Dan invited you to 2 projects", for an invite of GET /v1/invites.
export function inviteTitle(invite) {
  const count = Array.isArray(invite?.projects) ? invite.projects.length : 0;
  return `${personLabel(invite?.owner)} invited you to ${count ? plural(count, "project") : "their team"}`;
}
