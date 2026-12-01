// 使用本机已安装的 SolidWorks 官方 COM API，不操作用户其他文档。
// 几何源来自同目录 exports 中的独立 STEP；原生装配保留两个机构自由度。
using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Runtime.InteropServices;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using SolidWorks.Interop.swmotionstudy;

public static class BuildSolidWorks
{
    static SldWorks sw;
    static string root;
    static void Log(string s) { Console.WriteLine(s); Console.Out.Flush(); }
    static void Require(bool value, string message) { if (!value) throw new Exception(message); }

    static string ImportGroup(string name)
    {
        string output = Path.Combine(root, "solidworks", name + ".SLDPRT");
        int error = 0, warning = 0;
        string input = Path.Combine(root, "exports", name + ".step");
        Log("Import " + input);
        var data = sw.GetImportFileData(input);
        ModelDoc2 doc = sw.LoadFile4(input, "r", data, ref error);
        Require(doc != null && error == 0, "Import failed: " + error);
        Log("Imported type " + doc.GetType() + ", " + doc.GetTitle());
        bool saved = doc.Extension.SaveAs(output, 0, 1, null, ref error, ref warning);
        Require(saved && error == 0 && File.Exists(output), "Part save failed: " + error);
        Log("Saved " + output + "; warnings=" + warning);
        sw.CloseDoc(doc.GetTitle());
        ModelDoc2 part = sw.OpenDoc6(output, 1, 1, "", ref error, ref warning);
        Require(part != null, "Cannot reopen saved part " + name);
        return output;
    }

    static Face2 CylinderFace(Component2 component, double radius)
    {
        object info;
        object[] bodies = (object[])component.GetBodies3(0, out info);
        foreach (Body2 body in bodies)
            foreach (Face2 face in (object[])body.GetFaces())
            {
                Surface surface = (Surface)face.GetSurface();
                if (!surface.IsCylinder()) continue;
                double[] p = (double[])surface.CylinderParams;
                if (Math.Abs(Math.Abs(p[3]) - 1) < 1e-6 && Math.Abs(p[6] - radius) < 1e-6 && Math.Abs(p[1] - .060) < 1e-6 && Math.Abs(p[2] - .220) < 1e-6)
                    return face;
            }
        throw new Exception("No X-axis cylinder r=" + radius + " on " + component.Name2);
    }

    static Feature RightPlane(Component2 component)
    {
        ModelDoc2 doc = (ModelDoc2)component.GetModelDoc2();
        int index = 0;
        for (Feature f = (Feature)doc.FirstFeature(); f != null; f = (Feature)f.GetNextFeature())
        {
            if (f.GetTypeName2() != "RefPlane") continue;
            index++;
            if (index == 3) return component.FeatureByName(f.Name);
        }
        throw new Exception("Missing standard reference plane: " + component.Name2);
    }

    static void Mate(AssemblyDoc assembly, ModelDoc2 doc, Component2 fixedPart, Component2 moving, double fixedRadius, double movingRadius, string label)
    {
        doc.ClearSelection2(true);
        Face2 a = CylinderFace(fixedPart, fixedRadius), b = CylinderFace(moving, movingRadius);
        var data = (ConcentricMateFeatureData)assembly.CreateMateData((int)swMateType_e.swMateCONCENTRIC);
        data.EntitiesToMate = new object[] { a, b };
        data.MateAlignment = (int)swMateAlign_e.swMateAlignCLOSEST;
        data.LockRotation = false;
        Feature mate = (Feature)assembly.CreateMate(data);
        Require(mate != null, "Concentric mate failed: " + label);
        mate.Name = label + "_AXIS";
        Log("Created concentric " + label);
        doc.ClearSelection2(true);
        Require(RightPlane(fixedPart).Select2(false, 1), "Cannot select fixed datum");
        Require(RightPlane(moving).Select2(true, 1), "Cannot select moving datum");
        int error;
        Mate2 planeMate = assembly.AddMate5(0, 0, false, 0, 0, 0, 0, 0, 0, 0, 0, false, false, 0, out error);
        Require(planeMate != null && error == 0, "Axial datum mate failed: " + label + ", error=" + error);
        Log("Created axial datum " + label);
        doc.ClearSelection2(true);
    }

    static double MatrixDiff(double[] a, double[] b)
    {
        double m = 0;
        for (int i = 0; i < 12; i++) m = Math.Max(m, Math.Abs(a[i] - b[i]));
        return m;
    }

    [STAThread]
    public static int Main(string[] args)
    {
        try
        {
            root = Path.GetFullPath(args[0]);
            Directory.CreateDirectory(Path.Combine(root, "solidworks"));
            try { sw = (SldWorks)Marshal.GetActiveObject("SldWorks.Application"); }
            catch { sw = (SldWorks)Activator.CreateInstance(Type.GetTypeFromProgID("SldWorks.Application")); }
            sw.Visible = true;
            sw.UserControl = true;
            Log("Connected SolidWorks " + sw.RevisionNumber());
            bool oldInterconnect = sw.GetUserPreferenceToggle(691);
            bool oldMultibody = sw.GetUserPreferenceToggle(220);
            int oldStructure = sw.GetUserPreferenceIntegerValue(579);
            int oldSave = sw.GetUserPreferenceIntegerValue(201);
            string[] paths;
            try
            {
                sw.SetUserPreferenceToggle(691, false);
                sw.SetUserPreferenceToggle(220, true);
                sw.SetUserPreferenceIntegerValue(579, 2);
                sw.SetUserPreferenceIntegerValue(201, 1);
                paths = new[] { ImportGroup("Fixed_Frame"), ImportGroup("Rotating_Train"), ImportGroup("Floating_Reaction") };
            }
            finally
            {
                sw.SetUserPreferenceToggle(691, oldInterconnect);
                sw.SetUserPreferenceToggle(220, oldMultibody);
                sw.SetUserPreferenceIntegerValue(579, oldStructure);
                sw.SetUserPreferenceIntegerValue(201, oldSave);
            }
            string template = sw.GetDocumentTemplate(2, "", 0, 0, 0);
            if (String.IsNullOrEmpty(template)) template = @"C:\ProgramData\SOLIDWORKS\SOLIDWORKS 2026\templates\gb_assembly.asmdot";
            ModelDoc2 model = (ModelDoc2)sw.NewDocument(template, 0, 0, 0);
            Require(model != null, "Cannot create assembly");
            AssemblyDoc assembly = (AssemblyDoc)model;
            MathUtility math = (MathUtility)sw.GetMathUtility();
            double[] identity = new double[] { 1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0 };
            Component2[] components = new Component2[3];
            for (int i = 0; i < 3; i++)
            {
                components[i] = assembly.AddComponent5(paths[i], 0, "", false, "", 0, 0, 0);
                Require(components[i] != null, "Cannot add " + paths[i]);
                components[i].Transform2 = (MathTransform)math.CreateTransform(identity);
                if (i > 0)
                {
                    components[i].Select4(false, null, false);
                    assembly.UnfixComponent();
                    model.ClearSelection2(true);
                }
            }
            Mate(assembly, model, components[0], components[1], .0127, .0125, "SHAFT_REVOLUTE");
            Mate(assembly, model, components[0], components[2], .034, .0345, "REACTION_REVOLUTE");
            model.EditRebuild3();
            model.ShowNamedView2("", 7);
            model.ViewZoomtofit2();
            string dest = Path.Combine(root, "solidworks", "Spider_Torque_Rig.SLDASM");
            int error = 0, warning = 0;
            Require(model.Extension.SaveAs(dest, 0, 1, null, ref error, ref warning), "Save assembly failed " + error);
            Log("Saved native assembly " + dest);

            // SW 动画研究使用恒速马达，不需要假装是带负载的动力学分析。
            MotionStudyManager manager = (MotionStudyManager)model.Extension.GetMotionStudyManager();
            MotionStudy study = manager.CreateMotionStudy();
            study.Name = "Shaft_15rpm_Slow_Demo_NOT_DYNAMICS";
            Require(study.Activate(), "Cannot activate animation study");
            study.StudyType = (int)swMotionStudyType_e.swMotionStudyTypeAssembly;
            Require(study.SetDuration(8), "Cannot set animation duration");
            Face2 motorFace = CylinderFace(components[1], .0125);
            SimulationMotorFeatureData motor = (SimulationMotorFeatureData)study.CreateDefinition(78);
            Require(motor != null, "Motor definition unavailable");
            motor.DirectionReference = motorFace;
            motor.Location = motorFace;
            motor.RelativeComponent = components[0];
            motor.ConstantSpeedMotor(15);
            Feature motorFeature = (Feature)study.CreateFeature(motor);
            Require(motorFeature != null, "Motor creation failed");
            motorFeature.Name = "OUTPUT_SHAFT_15RPM_VIEW_ONLY";
            Require(study.Calculate(), "Animation calculation failed");
            study.SetTime(0);
            double[] start = (double[])components[1].Transform2.ArrayData;
            study.SetTime(1);
            double[] later = (double[])components[1].Transform2.ArrayData;
            double diff = MatrixDiff(start, later);
            Require(diff > .05, "Study calculated but rotor did not move");
            Log("Verified rotor motion matrix delta " + diff);
            study.SetTime(0);
            model.ViewZoomtofit2();
            bool image = model.SaveBMP(Path.Combine(root, "solidworks", "SW_Assembly.bmp"), 1600, 1000);
            Require(model.Save3(1, ref error, ref warning), "Cannot save study " + error);
            string proof = "{\n  \"nativeAssembly\":true,\n  \"componentGroups\":3,\n  \"mates\":4,\n  \"motionCalculated\":true,\n  \"rotorTransformDelta\":" + diff.ToString(System.Globalization.CultureInfo.InvariantCulture) + ",\n  \"demoRpm\":15,\n  \"screenshotSaved\":" + image.ToString().ToLowerInvariant() + ",\n  \"physicalValidation\":false\n}\n";
            File.WriteAllText(Path.Combine(root, "solidworks", "verification.json"), proof);
            Require(study.PlayFromStart(), "Saved animation cannot play");
            Log("DONE: native assembly and animated study verified.");
            return 0;
        }
        catch (Exception e) { Log(e.ToString()); return 1; }
    }
}
