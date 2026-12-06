import { Controller, Get } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiSchema,
  ApiTags,
} from '@nestjs/swagger';

@ApiSchema({ name: 'Health', title: 'API health status' })
class HealthModel {
  @ApiProperty({
    enum: ['ok'],
    description: 'Indicates that the API responds to HTTP requests.',
  })
  status!: 'ok';
}

@ApiTags('Sistem')
@Controller('health')
export class HealthController {
  @Get()
  @ApiOperation({
    operationId: 'getHealth',
    summary: 'Check service health',
    description: 'HTTP health check that does not require authentication.',
    security: [],
  })
  @ApiOkResponse({
    description: 'The API is ready to receive requests.',
    type: HealthModel,
    example: { status: 'ok' },
  })
  getHealth() {
    return { status: 'ok' };
  }
}
