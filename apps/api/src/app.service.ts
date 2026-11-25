import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  getHello(): string {
    return 'Hello World!';
  }
}
// Trial for #7020 cut 1: runs the api shards once on 4 vCPU; T3 closes this PR unmerged.
