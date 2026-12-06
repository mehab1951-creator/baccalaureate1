import express from 'express';
import { settings } from '../../config/settings.ts';

const router = express.Router();

router.get('/public', (_req, res) => {
  res.json({
    platformName: settings.PLATFORM_NAME,
    researchPriceEgp: settings.RESEARCH_PRICE_EGP,
    packagePriceEgp: settings.PACKAGE_PRICE_EGP,
    vodafoneCashNumber: settings.VODAFONE_CASH_NUMBER,
    instapayHandle: settings.INSTAPAY_HANDLE,
    instapayAlias: settings.INSTAPAY_ALIAS,
    adminWhatsappNumber: settings.ADMIN_WHATSAPP_NUMBER,
    questionsCount: settings.QUESTIONS_COUNT,
    maxGroupStudents: settings.MAX_GROUP_STUDENTS,
    targetWords: settings.TARGET_WORDS,
    minTargetWords: settings.MIN_TARGET_WORDS,
    maxTargetWords: settings.MAX_TARGET_WORDS,
    minPages: settings.MIN_PAGES,
    maxPages: settings.MAX_PAGES,
    commonSubjects: settings.COMMON_SUBJECTS,
    packageMandatorySubjects: settings.PACKAGE_MANDATORY_SUBJECTS,
    baccalaureateTracks: settings.BACCALAUREATE_TRACKS,
  });
});

export default router;
