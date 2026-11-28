import fs from "fs";
import { Router } from "express";
import { upload } from "../middleware/upload";
import { sessionManager } from "../services/sessionManager";
import { analyzeFile, FileValidationError } from "../services/fileAnalyzer";
import { generateAccessCode, saveDocumentRecord } from "../services/database";
import { asyncHandler } from "../middleware/errorHandler";

const router = Router();
const inFlightUploads = new Set<string>();

router.post(
  "/upload",
  (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err) {
        if (err.message === "UNSUPPORTED_FILE_TYPE") {
          res.status(400).json({
            error: { message: "Unsupported file type. Please upload a PDF, DOCX, PPTX, PNG, or JPEG.", code: "UNSUPPORTED_FILE_TYPE" },
          });
          return;
        }
        if (err.code === "LIMIT_FILE_SIZE") {
          res.status(400).json({
            error: { message: "File is too large. Maximum size is 50MB.", code: "FILE_TOO_LARGE" },
          });
          return;
        }
        next(err);
        return;
      }
      next();
    });
  },
  asyncHandler(async (req, res) => {
    const sessionId = req.body?.sessionId as string;
    const clientToken = req.body?.clientToken as string | undefined;

    if (!sessionId) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlink(req.file.path, () => undefined);
      }
      const err = new Error("sessionId is required");
      (err as any).statusCode = 400;
      throw err;
    }
    const session = sessionManager.requireSession(sessionId);

    if (!req.file) {
      const err = new Error("No file was uploaded");
      (err as any).statusCode = 400;
      throw err;
    }

    // First-upload priority lock: if another device is currently uploading or already uploaded, reject with 409
    const alreadyLockedToOther =
      (Boolean(session.file) || (session.stage !== "CREATED" && session.stage !== "AWAITING_UPLOAD")) &&
      Boolean(session.attachedClientToken) &&
      session.attachedClientToken !== clientToken;

    if (inFlightUploads.has(sessionId) || alreadyLockedToOther) {
      if (fs.existsSync(req.file.path)) {
        fs.unlink(req.file.path, () => undefined);
      }
      res.status(409).json({
        error: {
          message: "System is right now connected to another device.",
          code: "KIOSK_CONNECTED_TO_OTHER_DEVICE",
        },
      });
      return;
    }

    inFlightUploads.add(sessionId);
    try {
      const meta = await analyzeFile({
        path: req.file.path,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
      });

      const accessCode = generateAccessCode();
      const metaWithCode = { ...meta, accessCode };

      const updated = sessionManager.update(session.id, {
        file: metaWithCode,
        accessCode,
        stage: "FILE_UPLOADED",
        attachedClientToken: clientToken || session.attachedClientToken || "phone_client",
      });

      // Explicitly persist to database
      await saveDocumentRecord(updated, accessCode);

      res.json(updated);
    } catch (err) {
      // Validation failed — clean up the temp file immediately, nothing to keep.
      if (fs.existsSync(req.file.path)) {
        fs.unlink(req.file.path, () => undefined);
      }
      if (err instanceof FileValidationError) {
        res.status(400).json({ error: { message: err.message, code: "FILE_VALIDATION_FAILED" } });
        return;
      }
      throw err;
    } finally {
      inFlightUploads.delete(sessionId);
    }
  })
);

/** Serves the uploaded document file for mobile live preview. */
router.get(
  "/file/:sessionId/preview",
  asyncHandler(async (req, res) => {
    const session = sessionManager.requireSession(req.params.sessionId);
    if (!session.file || !fs.existsSync(session.file.storedPath)) {
      res.status(404).send("File not found");
      return;
    }
    res.setHeader("Content-Type", session.file.mimeType);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(session.file.originalName)}"`);
    res.sendFile(session.file.storedPath);
  })
);

export default router;
