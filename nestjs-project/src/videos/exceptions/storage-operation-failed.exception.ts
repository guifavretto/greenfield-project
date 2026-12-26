import { DomainException } from '../../common/exceptions/domain.exception';

export class StorageOperationFailedException extends DomainException {
  constructor(message = 'Object storage operation failed') {
    super('STORAGE_OPERATION_FAILED', 502, message);
  }
}
