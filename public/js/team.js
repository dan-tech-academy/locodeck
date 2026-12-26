// Team helpers shared by the team, invites, projects and settings views: labels built from the
// role, owner and project fields of the API. They only build strings, so they also run in Node for
// tests.
import { t } from "./i18n.js";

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
  if (!isMemberProject(project)) return t("team.owner");
  const owner = String(project.owner?.name ?? "").trim();
  return owner ? t("team.memberOf", { owner }) : t("team.member");
}

// The ID of a project whose name another one in the list has too, which is what tells the two apart;
// empty for every other project.
export function twinId(project, projects) {
  const name = (p) => String(p?.name ?? "").trim().toLowerCase();
  return projects.some((p) => p.slug !== project.slug && name(p) === name(project)) ? project.slug : "";
}

// What the server calls people who are gone (worker/core.ts, worker/mentions.ts): no name, but words of ours.
const GONE = { "Deleted account": "word.deletedAccount", "Former member": "word.formerMember", someone: "word.someone" };
export const nameSaid = (name) => (Object.hasOwn(GONE, name) ? t(GONE[name]) : String(name ?? "").trim());

// The text of a comment in parts: each name in it as `named(name, id)` draws it, whose @ is in front, and what
// stands between them as `plain(text)` does.
export function namesIn({ text, mentions = [] }, named, plain = (words) => words) {
  const parts = [];
  let from = 0;
  for (const { user_id: id, start, end } of mentions) {
    const name = text.slice(start + 1, end);
    // only who is gone has words for a name: a member can be called the same
    parts.push(plain(text.slice(from, start)), named(id ? name : nameSaid(name), id));
    from = end;
  }
  return [...parts, plain(text.slice(from))];
}

// A person as a list shows them: their name, or their email when they have no name.
export function personLabel(person) {
  return String(person?.name ?? "").trim() || String(person?.email ?? "").trim() || t("word.someone");
}

// "app-mobile, web" from [{ slug, name }], by name; "No projects" for none.
export function projectNames(projects) {
  const names = (Array.isArray(projects) ? projects : []).map((p) => String(p?.name || p?.slug || "").trim()).filter(Boolean);
  return names.length ? names.join(", ") : t("team.noProjects");
}

// The link the owner sends an invited person: the API's `url`, which holds the invite's secret.
// Accepting needs that secret, so no link can be made from the invite's ID alone.
export function inviteLink(invite) {
  return String(invite?.url ?? "").trim();
}

// The secret of an invite link, from the query of the invite page (#/invites/<id>?t=<secret>);
// empty when the page was opened without it, from the banner or the invites list.
export function inviteToken(query) {
  return String(query?.get?.("t") ?? "").trim();
}

// The invite page of an invite, with the link's secret when there is one, so signing in again comes
// back to a page that can still accept it.
export function invitePage(id, token = "") {
  return `#/invites/${encodeURIComponent(id)}${token ? `?t=${encodeURIComponent(token)}` : ""}`;
}

// "Dan invited you to 2 projects", for an invite of GET /v1/invites.
export function inviteTitle(invite) {
  const count = Array.isArray(invite?.projects) ? invite.projects.length : 0;
  const who = personLabel(invite?.owner);
  return count ? t("team.invitedTo", { who, n: count }) : t("team.invitedToTeam", { who });
}

// "Created by Ana" for a project API key or webhook a member of the owner's team created; empty for
// one the owner created, or one from before creators were recorded.
export function creatorLabel(item) {
  const name = nameSaid(item?.created_by?.name);
  return name ? t("team.createdBy", { name }) : "";
}

// Why a paused key or webhook does nothing: the member who created it has no access to the project
// now. `what` is "key" or "webhook".
export function pausedReason(item, what) {
  const who = nameSaid(item?.created_by?.name);
  if (who) return t(what === "key" ? "team.paused.key" : "team.paused.webhook", { who });
  return t(what === "key" ? "team.paused.keyNobody" : "team.paused.webhookNobody");
}
