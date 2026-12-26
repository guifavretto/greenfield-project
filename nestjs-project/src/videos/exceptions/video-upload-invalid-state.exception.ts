import { DomainException } from '../../common/exceptions/domain.exception';

export class VideoUploadInvalidStateException extends DomainException {
  constructor(
    message = 'Video upload is not in a valid state for this operation',
  ) {
    super('VIDEO_UPLOAD_INVALID_STATE', 409, message);
  }
}
