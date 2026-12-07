export enum SCRAP_CATEGORIES_ENUM {
  Commentary = 'Commentary',
  Ranking = 'Ranking',
  Gaming = 'Gaming',
  Animation = 'Animation',
}

export const Scrap_categories: string[] = [
  SCRAP_CATEGORIES_ENUM.Commentary,
  SCRAP_CATEGORIES_ENUM.Ranking,
  SCRAP_CATEGORIES_ENUM.Gaming,
  SCRAP_CATEGORIES_ENUM.Animation,
];

const hashtag_tags = Object.values(SCRAP_CATEGORIES_ENUM).reduce(
  (acc, category) => {
    acc[category] = category.toLowerCase().replace(/\s&\s/g, '_');
    return acc;
  },
  {} as Record<string, string>,
);

export const hashtag_tags_array = Object.values(hashtag_tags).map(
  (tag) => `https://www.instagram.com/explore/tags/${tag}`,
);
