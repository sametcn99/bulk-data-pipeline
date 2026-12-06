import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { readApiConfig } from './config/env.js';
import { configureHttp } from './http/configure-http.js';

const { host, port, demoAuth } = readApiConfig(process.env);
const app = await NestFactory.create<NestExpressApplication>(AppModule);
configureHttp(app, demoAuth);
app.enableShutdownHooks();
await app.listen(port, host);

Logger.log(`API dinliyor: ${await app.getUrl()}`, 'API');
