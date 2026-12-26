import { DomainException } from '../../common/exceptions/domain.exception';

export class UnsupportedVideoFormatException extends DomainException {
  constructor(mimeType?: string) {
    super(
      'UNSUPPORTED_VIDEO_FORMAT',
      400,
      mimeType
        ? `Unsupported video format: ${mimeType}`
        : 'Unsupported video format',
    );
  }
}
