import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { MongooseModule, InjectModel } from '@nestjs/mongoose';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import {
  ViralContentStorageV2,
  ViralContentStorageV2Schema,
} from '../src/modules/viral-content/viral-content-storage-v2.schema';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, cache: true }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        uri: configService.get<string>('MONGODB_URI') || 'mongodb://localhost:27017/newDb',
      }),
      inject: [ConfigService],
    }),
    MongooseModule.forFeature([
      { name: ViralContentStorageV2.name, schema: ViralContentStorageV2Schema },
    ]),
  ],
})
class CheckModule {}

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(CheckModule);

  const model = app.get<Model<ViralContentStorageV2>>(
    'ViralContentStorageV2Model'
  );

  console.log('\n=== Instagram Videos by Niche ===');
  const nicheStats = await model.aggregate([
    { $match: { platform: 'instagram' } },
    { $unwind: '$niches' },
    { $group: { _id: '$niches', count: { $sum: 1 } } },
    { $sort: { count: -1 } },
  ]);
  nicheStats.forEach((doc) => console.log(`${doc._id}: ${doc.count}`));

  console.log('\n=== Total Instagram Videos ===');
  const total = await model.countDocuments({ platform: 'instagram' });
  console.log(total);

  console.log('\n=== Sample Instagram Videos (views/likes) ===');
  const samples = await model.find({ platform: 'instagram' }).limit(10).select('niches views likes viralityScore').lean();
  samples.forEach((doc: any) => {
    console.log(`Niche: ${doc.niches?.join(', ')} | Views: ${doc.views} | Likes: ${doc.likes} | Score: ${doc.viralityScore?.toFixed(3)}`);
  });

  console.log('\n=== All Platforms Summary ===');
  const platformStats = await model.aggregate([
    { $group: { _id: '$platform', count: { $sum: 1 } } },
    { $sort: { count: -1 } },
  ]);
  platformStats.forEach((doc) => console.log(`${doc._id}: ${doc.count}`));

  await app.close();
}

bootstrap();
