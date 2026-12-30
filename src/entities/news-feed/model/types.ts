export type FeedLinkKind = "external" | "google_form";

export type FeedAttachment = {
  id: string;
  fileName: string;
  extension: string;
  sizeBytes: number;
  mimeType: string;
  storagePath: string;
  sortOrder: number;
  createdAt: string | null;
};

export type FeedLink = {
  id: string;
  kind: FeedLinkKind;
  url: string;
  title: string;
  sortOrder: number;
};

export type FeedPollOption = {
  id: string;
  label: string;
  sortOrder: number;
  voteCount: number;
  selected: boolean;
  /** Auth user ids — filled only for poll managers (author / system admin). */
  voterUserIds: string[];
};

export type FeedPollAudienceMode = "legal_entities" | "branches" | "employees";

export type FeedPollAudienceTargetKind = "legal_entity" | "branch" | "employee";

export type FeedPollAudienceTarget = {
  kind: FeedPollAudienceTargetKind;
  id: string;
  /** Name of a legal entity / branch target as the server resolved it (B-13); employees are named on the client. */
  label?: string | null;
};

/** Legal entity the post is targeted at, with its server-resolved name. */
export type FeedPostLegalEntity = {
  id: string;
  label: string | null;
};

export type FeedPoll = {
  id: string;
  question: string;
  allowMultiple: boolean;
  endsAt: string | null;
  ended: boolean;
  hasVoted: boolean;
  showResults: boolean;
  /** Author / system admin may see named voters (any time). */
  canRevealVoters: boolean;
  /** Viewer is in the poll audience (independent of post visibility). */
  canVote: boolean;
  audienceMode: FeedPollAudienceMode;
  audienceTargets: FeedPollAudienceTarget[];
  eligibleCount: number;
  totalVotes: number;
  myOptionIds: string[];
  options: FeedPollOption[];
};
export type FeedComment = {
  id: string;
  authorId: string;
  body: string;
  replyToId: string | null;
  editedAt: string | null;
  createdAt: string;
};

export type FeedPost = {
  id: string;
  authorId: string;
  title: string;
  body: string;
  targetsAll: boolean;
  legalEntityIds: string[];
  /** The same legal entities with names from the server (B-13). */
  legalEntities: FeedPostLegalEntity[];
  /** When true, post is not limited by employee city. */
  targetsAllCities: boolean;
  cityIds: string[];
  createdAt: string;
  updatedAt: string;
  editedAt: string | null;
  attachments: FeedAttachment[];
  links: FeedLink[];
  poll: FeedPoll | null;
  comments: FeedComment[];
  commentCount: number;
  canManage: boolean;
};

export type FeedLinkInput = {
  kind: FeedLinkKind;
  url: string;
  title: string;
};

export type FeedPollInput = {
  question: string;
  allowMultiple: boolean;
  endsAt: string | null;
  options: string[];
  audienceMode: FeedPollAudienceMode;
  audienceTargets: FeedPollAudienceTarget[];
};

export type FeedPostInput = {
  title: string;
  body: string;
  targetsAll: boolean;
  legalEntityIds: string[];
  targetsAllCities: boolean;
  cityIds: string[];
  links: FeedLinkInput[];
  poll: FeedPollInput | null;
  /** When editing: keep existing poll if votes already cast. */
  keepPoll?: boolean;
};

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asBool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);
}

export function normalizeFeedAttachment(value: unknown): FeedAttachment | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id).trim();
  const storagePath = asString(row.storage_path).trim();
  if (!id || !storagePath) return null;
  return {
    id,
    fileName: asString(row.file_name, "file"),
    extension: asString(row.extension),
    sizeBytes: asNumber(row.size_bytes),
    mimeType: asString(row.mime_type, "application/octet-stream"),
    storagePath,
    sortOrder: asNumber(row.sort_order),
    createdAt: asNullableString(row.created_at),
  };
}

export function normalizeFeedLink(value: unknown): FeedLink | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id).trim();
  const kind = asString(row.kind).trim();
  const url = asString(row.url).trim();
  if (!id || !url) return null;
  if (kind !== "external" && kind !== "google_form") return null;
  return {
    id,
    kind,
    url,
    title: asString(row.title),
    sortOrder: asNumber(row.sort_order),
  };
}

function normalizeAudienceMode(value: unknown): FeedPollAudienceMode {
  const mode = asString(value).trim();
  if (mode === "branches" || mode === "employees") return mode;
  return "legal_entities";
}

function normalizeAudienceTargets(value: unknown): FeedPollAudienceTarget[] {
  if (!Array.isArray(value)) return [];
  const out: FeedPollAudienceTarget[] = [];
  for (const item of value) {
    const row = asRecord(item);
    if (!row) continue;
    const kind = asString(row.kind).trim();
    const id = asString(row.id).trim();
    if (!id) continue;
    if (kind !== "legal_entity" && kind !== "branch" && kind !== "employee") {
      continue;
    }
    out.push({ kind, id, label: asNullableString(row.label) });
  }
  return out;
}

function normalizePostLegalEntities(value: unknown): FeedPostLegalEntity[] {
  if (!Array.isArray(value)) return [];
  const out: FeedPostLegalEntity[] = [];
  for (const item of value) {
    const row = asRecord(item);
    if (!row) continue;
    const id = asString(row.id).trim();
    if (!id) continue;
    out.push({ id, label: asNullableString(row.label) });
  }
  return out;
}

export function normalizeFeedPoll(value: unknown): FeedPoll | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id).trim();
  const question = asString(row.question).trim();
  if (!id || !question) return null;
  const optionsRaw = Array.isArray(row.options) ? row.options : [];
  const options: FeedPollOption[] = [];
  for (const item of optionsRaw) {
    const opt = asRecord(item);
    if (!opt) continue;
    const optId = asString(opt.id).trim();
    const label = asString(opt.label).trim();
    if (!optId || !label) continue;
    options.push({
      id: optId,
      label,
      sortOrder: asNumber(opt.sort_order),
      voteCount: asNumber(opt.vote_count),
      selected: asBool(opt.selected),
      voterUserIds: asStringArray(opt.voter_user_ids),
    });
  }
  const ended = asBool(row.ended);
  const hasVoted = asBool(row.has_voted);
  // Legacy payloads without can_vote: anyone who can see the post may vote.
  const canVote =
    typeof row.can_vote === "boolean" ? row.can_vote : !hasVoted && !ended;
  const canRevealVoters =
    typeof row.can_reveal_voters === "boolean"
      ? row.can_reveal_voters
      : options.some((option) => option.voterUserIds.length > 0);
  return {
    id,
    question,
    allowMultiple: asBool(row.allow_multiple),
    endsAt: asNullableString(row.ends_at),
    ended,
    hasVoted,
    showResults: asBool(row.show_results),
    canRevealVoters,
    canVote,
    audienceMode: normalizeAudienceMode(row.audience_mode),
    audienceTargets: normalizeAudienceTargets(row.audience_targets),
    eligibleCount: asNumber(row.eligible_count),
    totalVotes: asNumber(row.total_votes),
    myOptionIds: asStringArray(row.my_option_ids),
    options,
  };
}

export function normalizeFeedComment(value: unknown): FeedComment | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id).trim();
  const authorId = asString(row.author_id).trim();
  const createdAt = asString(row.created_at).trim();
  if (!id || !authorId || !createdAt) return null;
  return {
    id,
    authorId,
    body: asString(row.body),
    replyToId: asNullableString(row.reply_to_id),
    editedAt: asNullableString(row.edited_at),
    createdAt,
  };
}

export function normalizeFeedPost(value: unknown): FeedPost | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id).trim();
  const authorId = asString(row.author_id).trim();
  const createdAt = asString(row.created_at).trim();
  if (!id || !authorId || !createdAt) return null;

  const attachments: FeedAttachment[] = [];
  for (const item of Array.isArray(row.attachments) ? row.attachments : []) {
    const parsed = normalizeFeedAttachment(item);
    if (parsed) attachments.push(parsed);
  }

  const links: FeedLink[] = [];
  for (const item of Array.isArray(row.links) ? row.links : []) {
    const parsed = normalizeFeedLink(item);
    if (parsed) links.push(parsed);
  }

  const comments: FeedComment[] = [];
  for (const item of Array.isArray(row.comments) ? row.comments : []) {
    const parsed = normalizeFeedComment(item);
    if (parsed) comments.push(parsed);
  }

  return {
    id,
    authorId,
    title: asString(row.title),
    body: asString(row.body),
    targetsAll: asBool(row.targets_all),
    legalEntityIds: asStringArray(row.legal_entity_ids),
    legalEntities: normalizePostLegalEntities(row.legal_entities),
    // Legacy payloads without city audience → visible to all cities.
    targetsAllCities:
      typeof row.targets_all_cities === "boolean"
        ? row.targets_all_cities
        : true,
    cityIds: asStringArray(row.city_ids),
    createdAt,
    updatedAt: asString(row.updated_at, createdAt),
    editedAt: asNullableString(row.edited_at),
    attachments,
    links,
    poll: normalizeFeedPoll(row.poll),
    comments,
    commentCount: asNumber(row.comment_count, comments.length),
    canManage: asBool(row.can_manage),
  };
}
