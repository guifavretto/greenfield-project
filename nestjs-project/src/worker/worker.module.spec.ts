import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { Video } from '../videos/entities/video.entity';
import { MediaProcessorService } from '../videos/media-processor.service';
import { VideoProcessingProcessor } from './video-processing.processor';

describe('WorkerModule wiring', () => {
  it('resolves VideoProcessingProcessor with real StorageModule and MediaProcessorService', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [storageConfig],
        }),
        StorageModule,
      ],
      providers: [
        MediaProcessorService,
        VideoProcessingProcessor,
        {
          provide: getRepositoryToken(Video),
          useValue: {},
        },
      ],
    }).compile();

    expect(moduleRef.get(VideoProcessingProcessor)).toBeInstanceOf(
      VideoProcessingProcessor,
    );

    await moduleRef.close();
  });
});
