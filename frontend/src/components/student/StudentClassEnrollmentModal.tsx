import ClassSelect from '@/components/ClassSelect';
import React, { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Loader2, BookOpen } from 'lucide-react';
import { useData } from '@/contexts/DataContext';

const StudentClassEnrollmentModal = ({ 
  isOpen, 
  onClose, 
  onEnroll, 
  loading,
  currentEnrollments 
}) => {
  const { classes } = useData();
  const [selectedClassId, setSelectedClassId] = useState("");

  // Filter out classes specifically:
  // 1. Classes user is already enrolled in
  // 2. We show BOTH active and suspended classes as per requirements "filtered by active and suspended classes"
  const availableClasses = classes.filter(cls => {
    const isEnrolled = currentEnrollments.some(e => e.class_id === cls.id);
    return !isEnrolled;
  });

  const handleSubmit = () => {
    if (selectedClassId) {
      onEnroll(selectedClassId);
      setSelectedClassId("");
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="bg-slate-950 border-slate-800 text-white sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookOpen className="h-5 w-5 text-blue-400" />
            Enroll in New Class
          </DialogTitle>
          <DialogDescription className="text-slate-400">
            Select a class from the list below to add it to your schedule.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="class-select" className="text-slate-200">Select Class</Label>
            <ClassSelect
              id="class-select" value={selectedClassId} onValueChange={setSelectedClassId}
              classes={availableClasses.map((cls) => ({ id: cls.id, name: cls.is_active ? cls.name : `${cls.name} (Suspended)` }))}
              placeholder={availableClasses.length ? 'Choose a class...' : 'No new classes available'}
              className="bg-slate-900 border-slate-700 text-white"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} className="text-slate-400 hover:text-white">
            Cancel
          </Button>
          <Button 
            onClick={handleSubmit} 
            disabled={!selectedClassId || loading}
            className="bg-blue-600 hover:bg-blue-700 text-white"
          >
            {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Enroll Now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default StudentClassEnrollmentModal;