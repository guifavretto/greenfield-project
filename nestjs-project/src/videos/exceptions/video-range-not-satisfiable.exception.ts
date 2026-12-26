import { DomainException } from '../../common/exceptions/domain.exception';

export class VideoRangeNotSatisfiableException extends DomainException {
  public readonly fileSize: number;

  constructor(fileSize: number) {
    super(
      'RANGE_NOT_SATISFIABLE',
      416,
      'Requested byte range is not satisfiable',
    );
    this.fileSize = fileSize;
  }
}
