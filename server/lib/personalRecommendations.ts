export type RecommendationCategory = 'movie' | 'series' | 'anime';

export const recommendationLimit = 20;

export function recommendationCategories(
  showAnime: boolean
): RecommendationCategory[] {
  return showAnime ? ['movie', 'series', 'anime'] : ['movie', 'series'];
}

export function publicRatingAdjustment(average: number, votes: number): number {
  // Shrink the effect of small samples toward a neutral score of 6.5.
  if (!Number.isFinite(average) || !Number.isFinite(votes) || votes <= 0) {
    return 0;
  }
  return (
    ((Math.min(10, Math.max(0, average)) - 6.5) / 2) * (votes / (votes + 100))
  );
}

export function selectBalancedRecommendations<
  T extends {
    category: RecommendationCategory;
    score: number;
    personalized: boolean;
    result: { id: number };
    mediaType: 'movie' | 'tv';
  },
>(candidates: T[], categories: RecommendationCategory[]): T[] {
  const perCategory = Math.ceil(recommendationLimit / categories.length);
  const ranks = categories.map((category) =>
    candidates
      .filter((candidate) => candidate.category === category)
      .sort(
        (a, b) =>
          Number(b.personalized) - Number(a.personalized) ||
          b.score - a.score ||
          a.result.id - b.result.id ||
          Number(a.mediaType === 'tv') - Number(b.mediaType === 'tv')
      )
  );

  const selected: T[] = [];
  for (let rank = 0; rank < perCategory; rank++) {
    for (const list of ranks) {
      const candidate = list[rank];
      if (candidate) selected.push(candidate);
    }
  }
  return selected.slice(0, recommendationLimit);
}
