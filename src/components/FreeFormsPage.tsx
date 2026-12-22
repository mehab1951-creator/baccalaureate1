import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Download,
  FileText,
  Loader2,
  Printer,
  User,
  Users,
} from 'lucide-react';
import {
  buildGroupOfficialFormHtml,
  buildIndividualOfficialFormHtml,
  downloadOfficialFormPdf,
  type GroupFreeFormRow,
} from '../lib/freeFormsPdf';

type FreeFormMode = 'select' | 'individual' | 'group';

const INITIAL_GROUP_ROWS: GroupFreeFormRow[] = [
  { studentName: '', subQuestion: '' },
  { studentName: '', subQuestion: '' },
  { studentName: '', subQuestion: '' },
  { studentName: '', subQuestion: '' },
  { studentName: '', subQuestion: '' },
];

export function FreeFormsPage() {
  const [mode, setMode] = useState<FreeFormMode>('select');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Individual form fields
  const [studentName, setStudentName] = useState('');
  const [researchGroupName, setResearchGroupName] = useState('');
  const [indMainQuestion, setIndMainQuestion] = useState('');
  const [assignedSubQuestion, setAssignedSubQuestion] = useState('');

  // Group form fields
  const [subject, setSubject] = useState('');
  const [teamName, setTeamName] = useState('');
  const [grpMainQuestion, setGrpMainQuestion] = useState('');
  const [groupRows, setGroupRows] = useState<GroupFreeFormRow[]>(INITIAL_GROUP_ROWS);

  const previewHtml = useMemo(() => {
    if (mode === 'individual') {
      return buildIndividualOfficialFormHtml(
        {
          studentName,
          researchGroupName,
          mainResearchQuestion: indMainQuestion,
          assignedSubQuestion,
        },
        false
      );
    }
    if (mode === 'group') {
      return buildGroupOfficialFormHtml(
        {
          subject,
          teamName,
          mainResearchQuestion: grpMainQuestion,
          rows: groupRows,
        },
        false
      );
    }
    return '';
  }, [
    mode,
    studentName,
    researchGroupName,
    indMainQuestion,
    assignedSubQuestion,
    subject,
    teamName,
    grpMainQuestion,
    groupRows,
  ]);

  const handleGroupRowChange = (
    index: number,
    field: keyof GroupFreeFormRow,
    value: string
  ) => {
    setGroupRows((prev) =>
      prev.map((row, idx) => (idx === index ? { ...row, [field]: value } : row))
    );
  };

  const handleDownloadIndividual = async (blankMode: boolean) => {
    setError(null);
    setNotice(null);

    if (!blankMode) {
      if (!studentName.trim() || !researchGroupName.trim() || !assignedSubQuestion.trim()) {
        setError(
          'يرجى إدخال اسم الطالب، واسم المجموعة البحثية، والسؤال الفرعي المسند إليه أولاً، أو استخدم زر تحميل الورقة فاضية تماماً.'
        );
        return;
      }
    }

    const actionKey = blankMode ? 'ind-blank' : 'ind-filled';
    setBusyAction(actionKey);
    try {
      const html = buildIndividualOfficialFormHtml(
        {
          studentName,
          researchGroupName,
          mainResearchQuestion: indMainQuestion,
          assignedSubQuestion,
        },
        blankMode
      );
      const filename = blankMode
        ? 'نموذج-العمل-الفردي-فارغ.pdf'
        : `نموذج-العمل-الفردي-${studentName.trim().slice(0, 30) || 'جاهز'}.pdf`;
      await downloadOfficialFormPdf(html, filename);
      setNotice(
        blankMode
          ? 'تم تحميل ورقة العمل الفردي فاضية تماماً (PDF مقاس A4) بنجاح.'
          : 'تم تحميل نموذج العمل الفردي بالبيانات (PDF جاهز للطباعة مقاس A4) بنجاح.'
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'تعذر إنشاء ملف PDF في المتصفح. يرجى المحاولة مرة أخرى.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadGroup = async (blankMode: boolean) => {
    setError(null);
    setNotice(null);

    if (!blankMode) {
      const hasAnyRow = groupRows.some(
        (r) => r.studentName.trim().length > 0 || r.subQuestion.trim().length > 0
      );
      if (!subject.trim() || !teamName.trim() || !grpMainQuestion.trim() || !hasAnyRow) {
        setError(
          'يرجى إدخال المادة الدراسية واسم مجموعة الفريق والسؤال البحثي الرئيسي وتعبئة صف واحد على الأقل من جدول الأسئلة الفرعية، أو تحميل الورقة فاضية تماماً.'
        );
        return;
      }
    }

    const actionKey = blankMode ? 'grp-blank' : 'grp-filled';
    setBusyAction(actionKey);
    try {
      const html = buildGroupOfficialFormHtml(
        {
          subject,
          teamName,
          mainResearchQuestion: grpMainQuestion,
          rows: groupRows,
        },
        blankMode
      );
      const filename = blankMode
        ? 'نموذج-العمل-الجماعي-فارغ.pdf'
        : `نموذج-العمل-الجماعي-${teamName.trim().slice(0, 30) || 'بيانات-الفريق'}.pdf`;
      await downloadOfficialFormPdf(html, filename);
      setNotice(
        blankMode
          ? 'تم تحميل ورقة العمل الجماعي فاضية تماماً (PDF مقاس A4) بنجاح.'
          : 'تم تحميل نموذج العمل الجماعي بالبيانات (PDF جاهز للطباعة مقاس A4) بنجاح.'
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'تعذر إنشاء ملف PDF في المتصفح. يرجى المحاولة مرة أخرى.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const switchMode = (nextMode: FreeFormMode) => {
    setError(null);
    setNotice(null);
    setMode(nextMode);
  };

  if (mode === 'select') {
    return (
      <section className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <div className="border-b border-white/12 pb-5 space-y-1.5">
          <div className="text-xs font-semibold text-[#00e5a3]">
            نماذج وزارة التربية والتعليم الرسمية · مقاس A4 · متاحة مجاناً للجميع
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#f0f4f8]">
            النماذج المجانية للمشروع البحثي
          </h1>
          <p className="text-sm text-[#94a3b8] max-w-2xl leading-relaxed">
            اختر نوع النموذج لتعبئة بياناتك وحفظ ملف PDF الرسمي مباشرة على جهازك بدون تسجيل دخول أو رسوم، مع ترك باقي الخانات جاهزة للكتابة بخط اليد بعد الطباعة.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-[#111a24] border border-white/12 hover:border-[#38bdf8]/45 rounded-2xl p-6 flex flex-col justify-between gap-6 transition-colors">
            <div className="space-y-3">
              <div className="w-11 h-11 rounded-xl bg-[#38bdf8]/12 border border-[#38bdf8]/30 text-[#38bdf8] flex items-center justify-center">
                <User className="w-5 h-5" />
              </div>
              <h2 className="font-display text-xl font-bold text-[#f0f4f8]">
                العمل الفردي
              </h2>
              <p className="text-sm text-[#94a3b8] leading-relaxed">
                نموذج خطة العمل الفردي والخريطة الزمنية: يشمل اسم الطالب، المجموعة البحثية، السؤال البحثي الرئيسي (اختياري)، والسؤال الفرعي المسند إليه مع إمكانية التحميل بالبيانات أو فارغاً للطباعة.
              </p>
            </div>

            <button
              type="button"
              onClick={() => switchMode('individual')}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-[#0b1118] bg-[#38bdf8] hover:bg-[#0ea5e9] rounded-xl transition-colors cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              <span>فتح نموذج العمل الفردي</span>
            </button>
          </div>

          <div className="bg-[#111a24] border border-white/12 hover:border-[#00e5a3]/45 rounded-2xl p-6 flex flex-col justify-between gap-6 transition-colors">
            <div className="space-y-3">
              <div className="w-11 h-11 rounded-xl bg-[#00e5a3]/12 border border-[#00e5a3]/30 text-[#00e5a3] flex items-center justify-center">
                <Users className="w-5 h-5" />
              </div>
              <h2 className="font-display text-xl font-bold text-[#f0f4f8]">
                العمل الجماعي
              </h2>
              <p className="text-sm text-[#94a3b8] leading-relaxed">
                النموذج الرسمي المعتمد لـ «بيانات المشروع والفريق»: يشمل المادة الدراسية، اسم مجموعة الفريق، السؤال البحثي الرئيسي، وجدول توزيع الأسئلة الفرعية (من 1 إلى 5) جاهزاً للطباعة A4.
              </p>
            </div>

            <button
              type="button"
              onClick={() => switchMode('group')}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-xl transition-colors cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              <span>فتح نموذج العمل الجماعي</span>
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/12 pb-4">
        <div className="space-y-1">
          <div className="text-xs font-semibold text-[#00e5a3]">
            {mode === 'individual'
              ? 'النماذج المجانية · نموذج العمل الفردي (A4)'
              : 'النماذج المجانية · نموذج بيانات المشروع والفريق (A4)'}
          </div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-[#f0f4f8]">
            {mode === 'individual' ? 'نموذج العمل الفردي' : 'نموذج العمل الجماعي'}
          </h1>
        </div>

        <button
          type="button"
          onClick={() => switchMode('select')}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/12 hover:bg-white/10 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          <span>العودة لاختيار النموذج</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs sm:text-sm text-[#fda4af]"
        >
          {error}
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="p-3.5 rounded-xl bg-[#00e5a3]/12 border border-[#00e5a3]/35 text-xs sm:text-sm text-[#6ee7b7]"
        >
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 bg-[#111a24] border border-white/12 rounded-2xl p-5 sm:p-6 space-y-4">
          {mode === 'individual' ? (
            <>
              <div className="space-y-3.5">
                <div>
                  <label
                    htmlFor="free-ind-student"
                    className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
                  >
                    اسم الطالب
                  </label>
                  <input
                    id="free-ind-student"
                    type="text"
                    value={studentName}
                    onChange={(e) => setStudentName(e.target.value)}
                    placeholder="اكتب اسم الطالب ثلاثياً أو رباعياً"
                    className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] bg-[#162230] border border-white/12 focus:border-[#38bdf8] focus:outline-none rounded-xl"
                  />
                </div>

                <div>
                  <label
                    htmlFor="free-ind-group"
                    className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
                  >
                    اسم المجموعة البحثية
                  </label>
                  <input
                    id="free-ind-group"
                    type="text"
                    value={researchGroupName}
                    onChange={(e) => setResearchGroupName(e.target.value)}
                    placeholder="مثال: مجموعة رواد المعرفة"
                    className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] bg-[#162230] border border-white/12 focus:border-[#38bdf8] focus:outline-none rounded-xl"
                  />
                </div>

                <div>
                  <label
                    htmlFor="free-ind-main-q"
                    className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
                  >
                    السؤال البحثي الرئيسي (اختياري)
                  </label>
                  <textarea
                    id="free-ind-main-q"
                    rows={2}
                    value={indMainQuestion}
                    onChange={(e) => setIndMainQuestion(e.target.value)}
                    placeholder="اتركه فارغاً لكتابته بخط اليد أو اكتبه هنا"
                    className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] bg-[#162230] border border-white/12 focus:border-[#38bdf8] focus:outline-none rounded-xl resize-y"
                  />
                </div>

                <div>
                  <label
                    htmlFor="free-ind-sub-q"
                    className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
                  >
                    السؤال الفرعي المسند إليه
                  </label>
                  <textarea
                    id="free-ind-sub-q"
                    rows={3}
                    value={assignedSubQuestion}
                    onChange={(e) => setAssignedSubQuestion(e.target.value)}
                    placeholder="اكتب السؤال الفرعي المكلف به الطالب"
                    className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] bg-[#162230] border border-white/12 focus:border-[#38bdf8] focus:outline-none rounded-xl resize-y"
                  />
                </div>
              </div>

              <div className="pt-2 flex flex-col gap-2.5">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleDownloadIndividual(false)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-xs sm:text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                >
                  {busyAction === 'ind-filled' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>تحميل نموذج العمل الفردي بالبيانات (PDF جاهز للطباعة)</span>
                </button>

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleDownloadIndividual(true)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#f0f4f8] bg-[#162230] border border-white/15 hover:bg-white/10 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                >
                  {busyAction === 'ind-blank' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Printer className="w-4 h-4 text-[#38bdf8]" />
                  )}
                  <span>تحميل الورقة فاضية تماماً (PDF)</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="free-grp-subject"
                      className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
                    >
                      المادة الدراسية
                    </label>
                    <input
                      id="free-grp-subject"
                      type="text"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="مثال: التاريخ / الكيمياء"
                      className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] bg-[#162230] border border-white/12 focus:border-[#00e5a3] focus:outline-none rounded-xl"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="free-grp-team"
                      className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
                    >
                      اسم مجموعة الفريق
                    </label>
                    <input
                      id="free-grp-team"
                      type="text"
                      value={teamName}
                      onChange={(e) => setTeamName(e.target.value)}
                      placeholder="مثال: فريق المستقبل"
                      className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] bg-[#162230] border border-white/12 focus:border-[#00e5a3] focus:outline-none rounded-xl"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="free-grp-main-q"
                    className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
                  >
                    السؤال البحثي الرئيسي
                  </label>
                  <textarea
                    id="free-grp-main-q"
                    rows={2}
                    value={grpMainQuestion}
                    onChange={(e) => setGrpMainQuestion(e.target.value)}
                    placeholder="اكتب السؤال البحثي الرئيسي للمشروع"
                    className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] bg-[#162230] border border-white/12 focus:border-[#00e5a3] focus:outline-none rounded-xl resize-y"
                  />
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[#cbd5e1]">
                    جدول توزيع الأسئلة الفرعية (من 1 إلى 5)
                  </div>
                  <div className="border border-white/12 rounded-xl overflow-hidden bg-[#0e161f]">
                    <div className="grid grid-cols-12 gap-2 px-3 py-2 bg-[#162230] border-b border-white/10 text-[11px] font-bold text-[#cbd5e1]">
                      <div className="col-span-1 text-center">#</div>
                      <div className="col-span-5">اسم الطالب</div>
                      <div className="col-span-6">السؤال الفرعي</div>
                    </div>
                    <div className="divide-y divide-white/8">
                      {groupRows.map((row, idx) => (
                        <div
                          key={idx}
                          className="grid grid-cols-12 gap-2 p-2 items-center"
                        >
                          <div className="col-span-1 text-center text-xs font-bold text-[#00e5a3] tabular-nums">
                            {idx + 1}
                          </div>
                          <div className="col-span-5">
                            <input
                              type="text"
                              aria-label={`اسم الطالب ${idx + 1}`}
                              value={row.studentName}
                              onChange={(e) =>
                                handleGroupRowChange(idx, 'studentName', e.target.value)
                              }
                              placeholder={`اسم الطالب ${idx + 1}`}
                              className="w-full px-2.5 py-1.5 text-xs text-[#f0f4f8] bg-[#162230] border border-white/10 focus:border-[#00e5a3] focus:outline-none rounded-lg"
                            />
                          </div>
                          <div className="col-span-6">
                            <input
                              type="text"
                              aria-label={`السؤال الفرعي ${idx + 1}`}
                              value={row.subQuestion}
                              onChange={(e) =>
                                handleGroupRowChange(idx, 'subQuestion', e.target.value)
                              }
                              placeholder={`السؤال الفرعي ${idx + 1}`}
                              className="w-full px-2.5 py-1.5 text-xs text-[#f0f4f8] bg-[#162230] border border-white/10 focus:border-[#00e5a3] focus:outline-none rounded-lg"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="pt-2 flex flex-col gap-2.5">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleDownloadGroup(false)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-xs sm:text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                >
                  {busyAction === 'grp-filled' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>تحميل نموذج العمل الجماعي بالبيانات (PDF جاهز للطباعة)</span>
                </button>

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleDownloadGroup(true)}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#f0f4f8] bg-[#162230] border border-white/15 hover:bg-white/10 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                >
                  {busyAction === 'grp-blank' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Printer className="w-4 h-4 text-[#38bdf8]" />
                  )}
                  <span>تحميل الورقة فاضية تماماً (PDF)</span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* Live A4 Sheet Preview */}
        <div className="lg:col-span-6 bg-[#111a24] border border-white/12 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between text-xs text-[#94a3b8]">
            <span className="font-semibold text-[#f0f4f8]">
              معاينة مباشرة للورقة الرسمية (مقاس A4)
            </span>
            <span>تُطبع باقي الخانات فارغة للكتابة بخط اليد</span>
          </div>
          <div className="w-full overflow-auto rounded-xl border border-white/15 bg-white">
            <iframe
              title="معاينة النموذج الرسمي مقاس A4"
              srcDoc={previewHtml}
              className="w-[794px] h-[1123px] border-0 block bg-white origin-top-right"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
