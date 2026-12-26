import { DomainException } from '../../common/exceptions/domain.exception';

export class VideoUploadNotOwnedException extends DomainException {
  constructor() {
    super(
      'VIDEO_UPLOAD_NOT_OWNED',
      403,
      'You do not have permission to access this video upload',
    );
  }
}
