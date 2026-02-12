const { NestFactory } = require('@nestjs/core');
const { ExpressAdapter } = require('@nestjs/platform-express');
const express = require('express');
const { join } = require('path');

let cachedApp;
let initializationError = null;

async function bootstrap() {
  if (cachedApp) {
    return cachedApp;
  }

  if (initializationError) {
    throw initializationError;
  }

  try {
    // Check required environment variables before initialization
    const requiredEnvVars = ['DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY'];
    const missingVars = requiredEnvVars.filter(varName => !process.env[varName]);
    
    if (missingVars.length > 0) {
      throw new Error(
        `Missing required environment variables: ${missingVars.join(', ')}. ` +
        `Please set these in your Vercel project settings → Environment Variables.`
      );
    }

    // Validate environment variable lengths
    if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters long.');
    }
    if (process.env.JWT_REFRESH_SECRET && process.env.JWT_REFRESH_SECRET.length < 32) {
      throw new Error('JWT_REFRESH_SECRET must be at least 32 characters long.');
    }
    if (process.env.ENCRYPTION_KEY && process.env.ENCRYPTION_KEY.length < 32) {
      throw new Error('ENCRYPTION_KEY must be at least 32 characters long.');
    }

    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    
    // Check if dist folder exists
    const fs = require('fs');
    const path = require('path');
    const distPath = path.join(__dirname, '../dist/app.module.js');
    
    if (!fs.existsSync(distPath)) {
      throw new Error(
        `Build output not found at ${distPath}. ` +
        `Make sure 'npm run build' completed successfully. ` +
        `The build should generate Prisma Client and compile TypeScript files.`
      );
    }
    
    const { AppModule } = require('../dist/app.module');
    const app = await NestFactory.create(AppModule, adapter, {
      logger: ['error', 'warn'],
    });

    const { ConfigService } = require('@nestjs/config');
    const configService = app.get(ConfigService);
    
    // CORS - allow all origins in serverless (Vercel handles this)
    app.enableCors({
      origin: true,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      exposedHeaders: ['Content-Range', 'X-Content-Range'],
      maxAge: 86400,
    });

    // Serve static frontend files if they exist
    const serveStaticFrontend = configService.get('SERVE_STATIC_FRONTEND') !== 'false';
    if (serveStaticFrontend) {
      try {
        const possiblePaths = [
          join(__dirname, '../../frontend/dist'),
          join(__dirname, '../../../frontend/dist'),
          join(process.cwd(), 'frontend/dist'),
          join(process.cwd(), '../frontend/dist'),
        ];
        
        let frontendDistPath = null;
        for (const path of possiblePaths) {
          try {
            if (fs.existsSync(path) && fs.existsSync(join(path, 'index.html'))) {
              frontendDistPath = path;
              break;
            }
          } catch {
            // Continue to next path
          }
        }
        
        if (frontendDistPath) {
          expressApp.use(express.static(frontendDistPath));
          
          // Backend API routes (no /api prefix in this project)
          const apiRoutes = ['/auth', '/users', '/invoices', '/sales', '/expenses', 
                            '/inventory', '/payroll', '/dashboard', '/health'];
          
          // Serve index.html for non-API routes
          expressApp.get('*', (req, res, next) => {
            const isApiRoute = apiRoutes.some(route => req.path.startsWith(route));
            if (!isApiRoute) {
              res.sendFile(join(frontendDistPath, 'index.html'));
            } else {
              next();
            }
          });
        }
      } catch (error) {
        // Frontend not available, continue without static serving
        console.warn('Frontend static files not found:', error.message);
      }
    }

    await app.init();
    cachedApp = expressApp;
    return expressApp;
  } catch (error) {
    initializationError = error;
    console.error('Failed to initialize NestJS app:', error);
    console.error('Error stack:', error.stack);
    throw error;
  }
}

module.exports = async (req, res) => {
  try {
    const app = await bootstrap();
    app(req, res);
  } catch (error) {
    console.error('Serverless function error:', error);
    console.error('Error details:', {
      message: error.message,
      stack: error.stack,
      name: error.name,
    });
    
    // Return a proper error response
    res.status(500).json({
      error: 'Internal Server Error',
      message: process.env.NODE_ENV === 'production' 
        ? 'Serverless function failed to initialize. Check Vercel logs for details.'
        : error.message,
      stack: process.env.NODE_ENV === 'production' ? undefined : error.stack,
    });
  }
};
