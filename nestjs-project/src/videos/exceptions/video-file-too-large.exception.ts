import { DomainException } from '../../common/exceptions/domain.exception';

export class VideoFileTooLargeException extends DomainException {
  constructor(maxBytes?: number) {
    super(
      'VIDEO_FILE_TOO_LARGE',
      400,
      maxBytes
        ? `Video file exceeds maximum allowed size of ${maxBytes} bytes`
        : 'Video file exceeds maximum allowed size',
    );
  }
}
