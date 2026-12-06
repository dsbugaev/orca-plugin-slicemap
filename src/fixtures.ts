// Sample answers for check scenarios and tests: the public Sports Club demo map of Slicemap.
import { AGENTS } from "../lib/naming.ts";
import { BACKLOG, type BoardView, type ConnectionView, type ProjectsView } from "./protocol.ts";

const base: ConnectionView = {
  connected: false,
  pending: false,
  accountName: null,
  canDisconnect: false,
  notice: null,
  appUrl: "https://app.slicemap.dev",
  host: "app.slicemap.dev",
  workspaces: [],
  problem: null,
  signInUrl: null,
  defaultAgent: "claude",
  agents: [...AGENTS],
};

export const disconnected: ConnectionView = base;

export const signingIn: ConnectionView = {
  ...base,
  pending: true,
  signInUrl: "https://app.slicemap.dev/oauth/authorize?response_type=code&client_id=sample",
};

export const connected: ConnectionView = {
  ...base,
  connected: true,
  accountName: "Sam",
  canDisconnect: true,
  workspaces: [
    { slug: "personal", name: "Personal" },
    { slug: "team", name: "Team" },
  ],
};

const projectsList = [
  { id: "p-club", name: "sports-club", hostId: "local", local: true },
  { id: "p-site", name: "club-website", hostId: "local", local: true },
];

const slicemapProjects = [
  { workspace: "personal", workspaceName: "Personal", slug: "sports-club", name: "Sports Club" },
  { workspace: "personal", workspaceName: "Personal", slug: "club-website", name: "Club website" },
  { workspace: "team", workspaceName: "Team", slug: "coach-app", name: "Coach app" },
];

export const unlinkedProjects: ProjectsView = {
  projects: projectsList,
  focusedProjectId: "p-site",
  slicemapProjects,
  links: {
    "p-club": { projectId: "p-club", slug: null, workspace: null, workspaceName: null, projectName: null, source: null, problem: null },
    "p-site": { projectId: "p-site", slug: null, workspace: null, workspaceName: null, projectName: null, source: null, problem: null },
  },
};

export const linkedProjects: ProjectsView = {
  ...unlinkedProjects,
  focusedProjectId: "p-club",
  links: {
    ...unlinkedProjects.links,
    "p-club": { projectId: "p-club", slug: "sports-club", workspace: "personal", workspaceName: "Personal", projectName: "Sports Club", source: "file", problem: null },
  },
};

const row = (number: string, title: string, status: string, estimateMinutes: number | null = null) => ({
  id: `id-${number}`,
  number,
  title,
  status,
  done: status === "Production",
  release: "First launch",
  epic: null,
  estimateMinutes,
});

export const sportsClubBoard: BoardView = {
  projectId: "p-club",
  workspace: "personal",
  workspaceName: "Personal",
  projectSlug: "sports-club",
  projectName: "Sports Club",
  projectUrl: "https://app.slicemap.dev/w/personal/p/sports-club",
  maps: [{ id: "map-1", title: "Sports Club" }],
  mapId: "map-1",
  releases: [
    { name: "First launch", active: true },
    { name: "Next up", active: false },
    { name: BACKLOG, active: false },
  ],
  release: "First launch",
  groups: [
    { name: "Ready to Dev", done: false, stories: [row("CLUB-6", "Reminder the day before class", "Ready to Dev", 30)] },
    { name: "In Development", done: false, stories: [row("CLUB-5", "Class list with attendance", "In Development", 45)] },
    {
      name: "Production",
      done: true,
      stories: [
        row("CLUB-1", "Schedule and prices page", "Production", 35),
        row("CLUB-2", "Sign up a kid in one click", "Production", 50),
        row("CLUB-3", "Pick a group by age", "Production", 40),
        row("CLUB-4", "Pay for a membership by card", "Production", 60),
      ],
    },
  ],
  next: {
    story: row("CLUB-5", "Class list with attendance", "In Development", 45),
    criteriaDone: 2,
    criteriaTotal: 3,
    url: "https://app.slicemap.dev/w/personal/p/sports-club/m/map-1?story=id-CLUB-5",
  },
};

/** The same project with a second map (variant A, 06.12.2026): the panel offers the Map choice. */
export const twoMapsBoard: BoardView = {
  ...sportsClubBoard,
  maps: [
    { id: "map-1", title: "Sports Club" },
    { id: "map-2", title: "Coach app" },
  ],
};

/** The second map's board: its own release and story. */
export const coachAppBoard: BoardView = {
  ...twoMapsBoard,
  mapId: "map-2",
  releases: [
    { name: "Coach beta", active: true },
    { name: BACKLOG, active: false },
  ],
  release: "Coach beta",
  groups: [{ name: "Idea", done: false, stories: [{ ...row("COACH-1", "Coach sees today's groups", "Idea"), release: "Coach beta" }] }],
  next: null,
};

/** The p-club link after its saved workspace left the grant (review 1). */
export const lostWorkspaceProjects: ProjectsView = {
  ...linkedProjects,
  links: {
    ...linkedProjects.links,
    "p-club": {
      projectId: "p-club", slug: "sports-club", workspace: null, workspaceName: null, projectName: null, source: "manual",
      problem: { code: "workspace_unavailable", message: 'Workspace "Personal" is no longer available.', workspace: "Personal" },
    },
  },
};

export const ambiguousProjects: ProjectsView = {
  ...linkedProjects,
  links: {
    ...linkedProjects.links,
    "p-club": {
      projectId: "p-club", slug: "sports-club", workspace: null, workspaceName: null, projectName: null, source: "file",
      problem: { code: "project_ambiguous", message: '.slicemap.json names "sports-club", which is in more than one of your workspaces. Choose the project here.' },
    },
  },
};
