// Door answers for the public Sports Club demo map (trimmed copies of real responses, 06.12.2026).
export const snapshot = {
  maps: [{ id: "fcd8dfcf-24fa-49d8-a3ae-b311db0ea56a", title: "Sports Club" }],
  releases: [
    { name: "First launch", position: 0 },
    { name: "Next up", position: 1000 },
  ],
  statuses: [
    { id: "s-idea", name: "Idea", done: false },
    { id: "s-ready", name: "Ready to Dev", done: false },
    { id: "s-dev", name: "In Development", done: false },
    { id: "s-qa", name: "Automated AI QA", done: false },
    { id: "s-prod", name: "Production", done: true },
  ],
  epics: [
    {
      title: "Find the club",
      stories: [
        { id: "c1", number: "CLUB-1", title: "Schedule and prices page", release: "First launch", status: "Production", done: true, estimate: { minutes: 35 } },
        { id: "c7", number: "CLUB-7", title: "Photos and videos from classes", release: "Next up", status: "Idea", done: false, estimate: null },
      ],
    },
    {
      title: "Attend classes",
      stories: [
        { id: "c5", number: "CLUB-5", title: "Class list with attendance", release: "First launch", status: "In Development", done: false, estimate: { minutes: 45, minMinutes: 32, maxMinutes: 68 } },
        { id: "c12", number: "CLUB-12", title: "Unsorted idea", release: null, status: null, done: false, estimate: null },
      ],
    },
    {
      title: "Get reminders",
      stories: [
        { id: "c6", number: "CLUB-6", title: "Reminder the day before class", release: "First launch", status: "Ready to Dev", done: false, estimate: { minutes: 30 } },
      ],
    },
  ],
};

const map = "fcd8dfcf-24fa-49d8-a3ae-b311db0ea56a";

/** slicemap_flow_state {projectSlug, storyMapId, reconciliation: "map"}; ids shortened. */
export const flow = {
  scope: { kind: "map", workspace: "personal", projectSlug: "sports-club", storyMapId: map, canWrite: true, mapTitle: "Sports Club" },
  activeRelease: { id: "r-first", name: "First launch" },
  counts: { raw: 0, ready: 1, inProgress: 1, awaitingAcceptance: 0 },
  focusStory: {
    id: "c5", number: "CLUB-5", title: "Class list with attendance", releaseId: "r-first", statusId: "s-dev",
    stage: "In Development", stageDescription: "The story is being built.", stageCode: "in-progress", phase: "inProgress", hasCriteria: true,
  },
  reconciliation: {
    scope: "map",
    storyKeys: ["CLUB"],
    stories: [
      { id: "c1", number: "CLUB-1", title: "Schedule and prices page", releaseId: "r-first", stage: "Production", phase: "done" },
      { id: "c7", number: "CLUB-7", title: "Photos and videos from classes", releaseId: "r-next", stage: "Idea", phase: "raw" },
      { id: "c5", number: "CLUB-5", title: "Class list with attendance", releaseId: "r-first", stage: "In Development", phase: "inProgress" },
      { id: "c12", number: "CLUB-12", title: "Unsorted idea", releaseId: null, stage: null, phase: "raw" },
      { id: "c6", number: "CLUB-6", title: "Reminder the day before class", releaseId: "r-first", stage: "Ready to Dev", phase: "ready" },
    ],
  },
  next: { action: "walk_story", skill: "sm-walk", target: { storyId: "c5", storyMapId: map, projectSlug: "sports-club", workspace: "personal" }, reasonCode: "story_in_progress", requiresOwnerChoice: false },
};

/** slicemap_get_story's story for the focus story: its criteria with their marks. */
export const focus = {
  id: "c5",
  number: "CLUB-5",
  title: "Class list with attendance",
  storyMapId: map,
  status: "In Development",
  release: "First launch",
  estimate: { minutes: 45, minMinutes: 32, maxMinutes: 68 },
  criteria: [
    { id: "a", text: "Coach marks who came to class", done: true },
    { id: "b", text: "Parent sees the kid's attendance history", done: true },
    { id: "c", text: "A missed class gets a reason", done: false },
  ],
};
