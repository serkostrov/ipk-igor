import { getSystemUserNameByAuthId, type Entity } from "@/entities/entity";
import { fetchFeedPollAudiencePreview } from "../api/news-feed-api";
import type {
  FeedPollAudienceMode,
  FeedPollAudienceTarget,
} from "../model/types";

export type FeedPollAudiencePreview = {
  eligibleUserIds: string[];
  eligibleCount: number;
  sampleNames: string[];
};

const PREVIEW_SAMPLE_SIZE = 8;

/**
 * Who may vote (B-13): the server expands the audience targets the same way
 * it does on publish — `feed_poll_audience_preview`. The browser only names
 * the sample, from the «Пользователи» catalog (contract §11.1).
 */
export async function previewFeedPollAudience(input: {
  entities: readonly Entity[];
  mode: FeedPollAudienceMode;
  targets: readonly FeedPollAudienceTarget[];
}): Promise<FeedPollAudiencePreview> {
  const result = await fetchFeedPollAudiencePreview(input.mode, input.targets);
  const sampleNames = result.eligibleUserIds
    .slice(0, PREVIEW_SAMPLE_SIZE)
    .map(
      (id) => getSystemUserNameByAuthId(input.entities, id) || id.slice(0, 8),
    )
    .sort((a, b) => a.localeCompare(b, "ru"));
  return {
    eligibleUserIds: result.eligibleUserIds,
    eligibleCount: result.eligibleCount,
    sampleNames,
  };
}
