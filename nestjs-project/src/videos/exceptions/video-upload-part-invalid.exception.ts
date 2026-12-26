import { DomainException } from '../../common/exceptions/domain.exception';

export class VideoUploadPartInvalidException extends DomainException {
  constructor(message = 'One or more upload part numbers are invalid') {
    super('VIDEO_UPLOAD_PART_INVALID', 400, message);
  }
}
