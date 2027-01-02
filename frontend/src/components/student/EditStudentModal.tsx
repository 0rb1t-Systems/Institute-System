import { MAX_PHOTO_INPUT_BYTES } from '@/lib/shrinkImage';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { 
  Dialog, 
  DialogContent, 
  DialogHeader, 
  DialogTitle, 
  DialogFooter 
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { updateStudentProfile, uploadStudentProfileImage, assignStudentAffiliate } from '@/lib/api';
import { Loader2, Upload, X } from 'lucide-react';
import { isValidEmail, isAffiliateEligibleUser } from '@/lib/utils';
import { normalizePhoneNumber, isValidPhoneFormat } from '@/lib/validatePhoneNumber';
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { notify, MESSAGES } from '@/lib/notify';

const EditStudentModal = ({ student, isOpen, onClose, onSuccess, users = [] }) => {
  const fileInputRef = useRef(null);

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phone: '',
    university_name: '',
    faculty: '',
    year: '',
    affiliate_id: 'none',
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<any>({});
  
  const [file, setFile] = useState(null);
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [isDragging, setIsDragging] = useState(false);

  const affiliates = useMemo(
    () => (users || []).filter(isAffiliateEligibleUser),
    [users],
  );

  // Initialize form when student changes or modal opens
  useEffect(() => {
    if (student && isOpen) {
      setFormData({
        name: student.name || '',
        email: student.email || '',
        phone: student.phone || '',
        university_name: student.university_name || '',
        faculty: student.faculty || '',
        year: student.year || '',
        affiliate_id: student.affiliate_id || 'none',
      });
      setPreviewUrl(student.avatar_url || null);
      setFile(null);
      setPhotoRemoved(false);
      setErrors({});
    }
  }, [student, isOpen]);

  const handleChange = (e) => {
    const { id, value } = e.target;
    setFormData(prev => ({ ...prev, [id]: value }));
    // Clear error for the field being edited
    if (errors[id]) {
      setErrors(prev => ({ ...prev, [id]: null }));
    }
  };

  const validateForm = () => {
    const newErrors: any = {};
    if (!formData.name.trim()) newErrors.name = MESSAGES.VALIDATION.FULL_NAME;
    if (!formData.email.trim()) newErrors.email = MESSAGES.VALIDATION.EMAIL_REQUIRED;
    else if (!isValidEmail(formData.email)) newErrors.email = MESSAGES.VALIDATION.EMAIL;
    
    const normalizedPhone = normalizePhoneNumber(formData.phone);
    if (!normalizedPhone) {
      newErrors.phone = MESSAGES.VALIDATION.PHONE_REQUIRED;
    } else if (!isValidPhoneFormat(normalizedPhone)) {
      newErrors.phone = MESSAGES.VALIDATION.PHONE;
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // --- Image Upload Handlers ---
  const processFile = useCallback((selectedFile) => {
    setErrors(prev => ({ ...prev, file: null }));

    if (!selectedFile) return;

    // Validate type
    const validTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!validTypes.includes(selectedFile.type)) {
      setErrors(prev => ({ ...prev, file: "Must be a JPG, PNG, GIF, or WebP image" }));
      return;
    }

    // Large photos are downscaled before upload
    if (selectedFile.size > MAX_PHOTO_INPUT_BYTES) {
      setErrors(prev => ({ ...prev, file: "Image must be smaller than 15MB" }));
      return;
    }

    setFile(selectedFile);
    const objectUrl = URL.createObjectURL(selectedFile);
    setPreviewUrl(objectUrl);
  }, []);

  const handleFileChange = (e) => {
    processFile(e.target.files[0]);
    // lets the same file be picked again
    e.target.value = '';
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFile(e.dataTransfer.files[0]);
    }
  };

  // Undo a newly picked photo: the saved one stays.
  const clearSelection = () => {
    setFile(null);
    setPreviewUrl(student?.avatar_url || null);
  };

  const removeSavedPhoto = async () => {
    if (!window.confirm('Remove this profile picture?')) return;
    try {
      const { removeAvatar } = await import('@/lib/api');
      await removeAvatar(student.id);
      setPreviewUrl(null);
      setPhotoRemoved(true);
      notify.success('Profile picture removed.');
      if (onSuccess) onSuccess();
    } catch (err) {
      notify.error(err, { context: 'EditStudentModal.removeSavedPhoto', fallback: MESSAGES.UPDATE_FAILED });
    }
  };

  // --- Submit Handler ---
  const handleSubmit = async (e) => {
    e.preventDefault();
    
    if (!validateForm()) return;

    setIsSubmitting(true);

    try {
      let finalAvatarUrl = photoRemoved ? null : student.avatar_url;

      // Upload new image if selected
      if (file) {
        finalAvatarUrl = await uploadStudentProfileImage(file, student.id);
      }

      const updateData = {
        name: formData.name,
        email: formData.email,
        phone: normalizePhoneNumber(formData.phone),
        university_name: formData.university_name,
        faculty: formData.faculty,
        year: formData.year,
        avatar_url: finalAvatarUrl
      };

      await updateStudentProfile(student.id, updateData);

      const previousAffiliate = student.affiliate_id || 'none';
      const nextAffiliate = formData.affiliate_id || 'none';
      if (previousAffiliate !== nextAffiliate) {
        await assignStudentAffiliate(student.id, nextAffiliate);
      }

      notify.success(MESSAGES.SUCCESS.STUDENT_UPDATED);
      
      if (onSuccess) onSuccess();
      onClose();

    } catch (error) {
      notify.error(error, {
        context: 'EditStudentModal',
        fallback: MESSAGES.UPDATE_FAILED,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!student) return null;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[550px] bg-slate-900 border-slate-800 text-slate-100 max-h-[90vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle>Edit Student Profile</DialogTitle>
        </DialogHeader>

        <form id="edit-student-form" onSubmit={handleSubmit} className="overflow-y-auto pr-2 py-4 space-y-6 flex-grow">
          
          {/* Avatar Upload Section */}
          <div className="flex flex-col items-center gap-4 bg-slate-950/50 p-4 rounded-xl border border-slate-800">
            <Label className="text-slate-300 w-full text-left font-semibold">Profile Picture</Label>
            
            <div className="flex items-center gap-6 w-full">
              <div className="relative">
                <Avatar className="h-24 w-24 border-2 border-slate-700 bg-slate-800">
                    <AvatarImage src={previewUrl} alt={formData.name} className="object-cover" />
                    <AvatarFallback className="bg-slate-800 text-slate-400 text-xl">
                        {formData.name?.substring(0, 2).toUpperCase() || 'ST'}
                    </AvatarFallback>
                </Avatar>
                {file && (
                    <button 
                        type="button" 
                        onClick={clearSelection}
                        className="absolute -top-2 -right-2 bg-red-500 text-white rounded-full p-1 hover:bg-red-600 transition-colors"
                        title="Remove selected image"
                    >
                        <X className="h-4 w-4" />
                    </button>
                )}
              </div>

              <div 
                className={`flex-1 border-2 border-dashed rounded-xl p-4 text-center transition-colors cursor-pointer
                  ${isDragging ? 'border-indigo-500 bg-indigo-500/10' : 'border-slate-700 hover:border-slate-500 hover:bg-slate-800/50'}
                  ${errors.file ? 'border-red-500 bg-red-500/10' : ''}
                `}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
              >
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  className="hidden" 
                  accept="image/jpeg,image/png,image/gif,image/webp" 
                  onChange={handleFileChange}
                />
                <div className="flex flex-col items-center justify-center gap-2 text-slate-400">
                  <Upload className="h-6 w-6 mb-1" />
                  <p className="text-sm font-medium text-slate-300">Click or drag image to upload</p>
                  <p className="text-xs text-slate-500">JPG, PNG, GIF, WEBP up to 15MB</p>
                </div>
              </div>
            </div>
            {!file && previewUrl && (
              <button type="button" onClick={removeSavedPhoto} className="self-start text-xs text-red-400 hover:underline">
                Remove current photo
              </button>
            )}
            {errors.file && <p className="text-xs text-red-400 w-full text-left">{errors.file}</p>}
          </div>

          <div className="space-y-4">
            <div className="grid gap-2">
              <Label htmlFor="name" className="text-slate-300">Full Name *</Label>
              <Input 
                id="name" 
                value={formData.name} 
                onChange={handleChange} 
                className={`bg-slate-950 border-slate-800 text-white ${errors.name ? 'border-red-500' : ''}`} 
              />
              {errors.name && <p className="text-xs text-red-400">{errors.name}</p>}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="email" className="text-slate-300">Email Address *</Label>
                <Input 
                  id="email" 
                  type="email" 
                  value={formData.email} 
                  onChange={handleChange} 
                  className={`bg-slate-950 border-slate-800 text-white ${errors.email ? 'border-red-500' : ''}`} 
                />
                {errors.email && <p className="text-xs text-red-400">{errors.email}</p>}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="phone" className="text-slate-300">Phone Number *</Label>
                <Input 
                  id="phone" 
                  value={formData.phone} 
                  onChange={handleChange} 
                  required
                  className={`bg-slate-950 border-slate-800 text-white ${errors.phone ? 'border-red-500' : ''}`} 
                />
                {errors.phone && <p className="text-xs text-red-400">{errors.phone}</p>}
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="university_name" className="text-slate-300">University</Label>
              <Input 
                id="university_name" 
                value={formData.university_name} 
                onChange={handleChange} 
                className="bg-slate-950 border-slate-800 text-white" 
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="faculty" className="text-slate-300">Faculty</Label>
                <Input 
                  id="faculty" 
                  value={formData.faculty} 
                  onChange={handleChange} 
                  className="bg-slate-950 border-slate-800 text-white" 
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="year" className="text-slate-300">Year of Study</Label>
                <Input 
                  id="year" 
                  value={formData.year} 
                  onChange={handleChange} 
                  className="bg-slate-950 border-slate-800 text-white" 
                />
              </div>
            </div>

            <div className="grid gap-2">
              <Label className="text-slate-300">Assign Affiliate</Label>
              <Select
                value={formData.affiliate_id}
                onValueChange={(v) => setFormData((p) => ({ ...p, affiliate_id: v }))}
              >
                <SelectTrigger className="bg-slate-950 border-slate-800 text-white">
                  <SelectValue placeholder="Select Affiliate" />
                </SelectTrigger>
                <SelectContent className="bg-slate-900 border-slate-800 text-white">
                  <SelectItem value="none">None</SelectItem>
                  {affiliates.length === 0 ? (
                    <div className="px-2 py-1.5 text-xs text-slate-500">
                      No affiliates yet. Create them in Users.
                    </div>
                  ) : (
                    affiliates.map((aff) => (
                      <SelectItem key={aff.id} value={aff.id}>
                        {aff.name || aff.full_name || aff.email}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              <p className="text-xs text-slate-500">
                Affiliates already registered for this institution. Saving applies commission on existing payments.
              </p>
            </div>
          </div>
        </form>

        <DialogFooter className="pt-4 border-t border-slate-800 mt-auto">
          <Button type="button" variant="ghost" onClick={onClose} disabled={isSubmitting} className="text-slate-400 hover:text-white hover:bg-slate-800">
            Cancel
          </Button>
          <Button type="submit" form="edit-student-form" disabled={isSubmitting} className="bg-indigo-600 hover:bg-indigo-700 text-white min-w-[120px]">
            {isSubmitting ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving...</> : 'Save Changes'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default EditStudentModal;
