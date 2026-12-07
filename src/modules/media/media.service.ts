import {
  GetObjectCommand,
  PutObjectCommand,
  S3,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ConfigService } from '@nestjs/config';
import { CONFIG } from 'src/constants/config.constant';
import {
  AWS_ERROR,
  AWS_SUCCESS,
} from 'src/constants/api-response/aws.response';
import { FOLDER_NAME } from 'src/constants/media.constant';
import {
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { SerializeHttpResponse } from 'src/utils/serializer';

@Injectable()
export class MediaService {
  private s3: S3;
  private s3Client: S3Client;
  private readonly bucketName: string;
  private readonly expiresIn: number;
  private readonly maxPresignExpiry = 7 * 24 * 60 * 60; // 7 days
  private readonly logger = new Logger(MediaService.name, { timestamp: true });

  constructor(private readonly configService: ConfigService) {
    const region = this.configService.get(CONFIG.AWS_REGION);
    const bucketName = this.configService.get(CONFIG.AWS_BUCKET_NAME);
    const accessKeyId = this.configService.get(CONFIG.AWS_ACCESS_KEY_ID);
    const expiresIn = this.configService.get(CONFIG.AWS_EXPIRES_IN);
    const secretAccessKey = this.configService.get(
      CONFIG.AWS_SECRET_ACCESS_KEY,
    );

    const credentials = { accessKeyId, secretAccessKey };
    this.s3 = new S3({ credentials, region });
    this.s3Client = new S3Client({ credentials, region });
    this.bucketName = bucketName;
    this.expiresIn = parseInt(expiresIn) || 3600;
  }

  async getFileBuffer(key: string): Promise<Buffer> {
    try {
      const command = new GetObjectCommand({
        Bucket: this.bucketName,
        Key: key,
      });
      const response = await this.s3Client.send(command);
      const streamToBuffer = async (stream: any): Promise<Buffer> => {
        return new Promise((resolve, reject) => {
          const chunks: any[] = [];
          stream.on('data', (chunk: any) => chunks.push(chunk));
          stream.on('error', reject);
          stream.on('end', () => resolve(Buffer.concat(chunks)));
        });
      };
      return await streamToBuffer(response.Body);
    } catch (error) {
      this.logger.error(`Error getting file buffer for key ${key}`, error);
      throw error;
    }
  }

  async deleteImage(fileName: string) {
    const params = { Bucket: this.bucketName, Key: fileName };

    try {
      await this.s3.deleteObject(params);
      return SerializeHttpResponse(
        null,
        HttpStatus.NO_CONTENT,
        AWS_SUCCESS.DELETE_FILE,
      );
    } catch (error) {
      return SerializeHttpResponse(
        null,
        HttpStatus.INTERNAL_SERVER_ERROR,
        AWS_ERROR.DELETE_FILE,
      );
    }
  }

  async uploadFile(path: string, file: Express.Multer.File) {
    const fileName = path;
    const params = {
      Bucket: this.bucketName,
      Key: fileName,
      Body: file.buffer,
      ContentType: file.mimetype,
    };

    try {
      const response = await new Upload({
        client: this.s3,
        params,
      }).done();

      return { name: fileName, url: response.Location };
    } catch (error) {
      this.logger.error(error);
      return null;
    }
  }

  async uploadProfile(
    folderName: FOLDER_NAME,
    file: Express.Multer.File,
    fileName: string,
  ) {
    const path = `${folderName}/${fileName}`;
    return await this.uploadFile(path, file);
  }

  async uploadPhysiques(folderName: FOLDER_NAME, file: Express.Multer.File) {
    const path = `${folderName}/${file.originalname}`;
    return await this.uploadFile(path, file);
  }

  async generateUploadPresignedUrl(
    fileName: string,
    folderName?: FOLDER_NAME,
    contentType?: string,
  ) {
    const key = this.getObjectKey(fileName, folderName);
    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: key,
      ...(contentType ? { ContentType: contentType } : {}),
    });

    try {
      const url = await this.generateSignedUrl(command);
      return {
        fileName,
        key,
        url,
        expiresIn: this.expiresIn,
        method: 'PUT',
      };
    } catch (error) {
      this.logger.error('Error generating upload presigned URL', error);
      throw new InternalServerErrorException('Unable to generate upload URL');
    }
  }

  async generateBulkUploadPresignedUrls(
    fileNames: string[],
    folderName?: FOLDER_NAME,
    contentType?: string,
  ) {
    return Promise.all(
      fileNames.map((fileName) =>
        this.generateUploadPresignedUrl(fileName, folderName, contentType),
      ),
    );
  }

  async generateGetPresignedUrl(fileName: string, folderName?: FOLDER_NAME) {
    const key = this.getObjectKey(fileName, folderName);
    const command = new GetObjectCommand({
      Bucket: this.bucketName,
      Key: key,
    });

    try {
      const url = await this.generateSignedUrl(command);
      return {
        fileName,
        key,
        url,
        expiresIn: this.expiresIn,
        method: 'GET',
      };
    } catch (error) {
      this.logger.error('Error generating download presigned URL', error);
      throw new InternalServerErrorException('Unable to generate download URL');
    }
  }

  async deleteByFileName(fileName: string, folderName?: FOLDER_NAME) {
    const key = this.getObjectKey(fileName, folderName);
    return this.deleteImage(key);
  }

  async generateBulkGetPresignedUrls(
    fileNames: string[],
    folderName?: FOLDER_NAME,
  ) {
    return Promise.all(
      fileNames.map((fileName) =>
        this.generateGetPresignedUrl(fileName, folderName),
      ),
    );
  }

  async deleteManyByFileNames(fileNames: string[], folderName?: FOLDER_NAME) {
    return Promise.all(
      fileNames.map((fileName) => this.deleteByFileName(fileName, folderName)),
    );
  }

  private getObjectKey(fileName: string, folderName?: FOLDER_NAME) {
    return folderName ? `${folderName}/${fileName}` : fileName;
  }

  private async generateSignedUrl(
    command: PutObjectCommand | GetObjectCommand,
  ) {
    return await getSignedUrl(this.s3Client as unknown as any, command as any, {
      expiresIn: this.expiresIn,
    });
  }
}
