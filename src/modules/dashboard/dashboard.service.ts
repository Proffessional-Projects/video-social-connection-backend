/* eslint-disable prettier/prettier */
import { Injectable, HttpStatus } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SavedVideo } from './saved-video.schema';
import { SavedScript } from './saved-script.schema';
import { ChannelAnalysis } from '../channel-analytics/channel-analysis.schema';
import { UploadedPost } from '../video-upload/uploaded-post.schema';
import {
  SerializeHttpResponse,
  SerializeHttpError,
} from 'src/utils/serializer';
import {
  DASHBOARD_SUCCESS,
  DASHBOARD_ERRORS,
} from 'src/constants/api-response/dashboard.response';

@Injectable()
export class DashboardService {
  constructor(
    @InjectModel(SavedVideo.name)
    private readonly savedVideoModel: Model<SavedVideo>,
    @InjectModel(SavedScript.name)
    private readonly savedScriptModel: Model<SavedScript>,
    @InjectModel(ChannelAnalysis.name)
    private readonly channelAnalysisModel: Model<ChannelAnalysis>,
    @InjectModel(UploadedPost.name)
    private readonly uploadedPostModel: Model<UploadedPost>,
  ) { }

  async getKPIs(userId: string) {
    try {
      const [
        savedVideosCount,
        savedScriptsCount,
        channelsAnalyzedCount,
        postsThisMonth,
      ] = await Promise.all([
        this.savedVideoModel.countDocuments({ userId }),
        this.savedScriptModel.countDocuments({ userId }),
        this.channelAnalysisModel.countDocuments({ userId }),
        this.getPostsThisMonthCount(userId),
      ]);

      return SerializeHttpResponse(
        {
          savedVideos: savedVideosCount,
          savedScripts: savedScriptsCount,
          channelsAnalyzed: channelsAnalyzedCount,
          postsThisMonth,
        },
        HttpStatus.OK,
        DASHBOARD_SUCCESS.KPIS_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  private async getPostsThisMonthCount(userId: string): Promise<number> {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    return this.uploadedPostModel.countDocuments({
      userId,
      createdAt: { $gte: startOfMonth },
    });
  }

  async getRecentVideos(userId: string) {
    try {
      const videos = await this.savedVideoModel
        .find({ userId })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean();

      const formattedVideos = videos.map((video: any) => ({
        ...video,
        isSaved: true,
        savedAt: video.createdAt || new Date(),
      }));

      return SerializeHttpResponse(
        formattedVideos,
        HttpStatus.OK,
        DASHBOARD_SUCCESS.RECENT_VIDEOS_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }

  async getRecentScripts(userId: string) {
    try {
      const scripts = await this.savedScriptModel
        .find({ userId })
        .sort({ createdAt: -1 })
        .limit(5)
        .select('title type hookQuality pacing createdAt')
        .lean();

      const formattedScripts = scripts.map((script: any) => ({
        id: script._id,
        title: script.title,
        type: script.type,
        hookQuality: script.hookQuality,
        pacing: script.pacing,
        savedAt: script.createdAt || new Date(),
      }));

      return SerializeHttpResponse(
        formattedScripts,
        HttpStatus.OK,
        DASHBOARD_SUCCESS.RECENT_SCRIPTS_FETCHED,
      );
    } catch (error) {
      return SerializeHttpError(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        error.message,
      );
    }
  }
}
