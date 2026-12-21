'use strict';

const express = require('express');
const multer = require('multer');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const config = require('../config');
const controller = require('../controllers/videoController');

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.uploadsDir),
  filename: (req, file, cb) => {
    cb(null, `upload_${uuidv4()}${path.extname(file.originalname).toLowerCase()}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: config.maxFileSizeMB * 1024 * 1024 },
});

const router = express.Router();

router.post('/upload', upload.single('file'), controller.upload);
router.post('/interpolate', controller.interpolate);
router.get('/progress/:taskId', controller.progress);
router.get('/result/:taskId', controller.result);
router.get('/download/:taskId', controller.download);
router.delete('/:videoId', controller.remove);

module.exports = router;
