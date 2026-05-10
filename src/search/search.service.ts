import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { Meilisearch, Index } from 'meilisearch';

@Injectable()
export class SearchService implements OnModuleInit {
  private client: Meilisearch;
  private userIndex: Index;
  private readonly logger = new Logger(SearchService.name);

  constructor() {
    this.client = new Meilisearch({
      host: process.env.MEILISEARCH_HOST || 'http://localhost:7700',
      apiKey: process.env.MEILISEARCH_KEY || 'masterKey123!',
    });
    this.userIndex = this.client.index('users');
  }

  async onModuleInit() {
    try {
      // Ensure index exists and configure searchable attributes
      await this.client.createIndex('users', { primaryKey: 'id' });
    } catch (error) {
      // Index might already exist, which is fine
    }

    try {
      await this.userIndex.updateSearchableAttributes([
        'username',
        'displayName',
      ]);
      await this.userIndex.updateFilterableAttributes(['isOnline']);
      await this.userIndex.updateTypoTolerance({
        enabled: true,
        minWordSizeForTypos: {
          oneTypo: 3,
          twoTypos: 6,
        },
      });
      this.logger.log('Meilisearch connected and configured for Users');
    } catch (e) {
      this.logger.error('Failed to configure Meilisearch: ', e);
    }
  }

  async indexUser(user: any) {
    try {
      await this.userIndex.addDocuments([
        {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          profilePictureUrl: user.profilePictureUrl,
          bio: user.bio,
          isOnline: user.isOnline,
        },
      ]);
    } catch (error) {
      this.logger.error('Error indexing user in Meilisearch', error);
    }
  }

  async searchUsers(query: string, limit: number = 20, offset: number = 0) {
    try {
      const searchResult = await this.userIndex.search(query, {
        limit,
        offset,
      });
      return {
        hits: searchResult.hits,
        estimatedTotalHits: searchResult.estimatedTotalHits,
      };
    } catch (error) {
      this.logger.error('Meilisearch search error', error);
      return { hits: [], estimatedTotalHits: 0 };
    }
  }
}
